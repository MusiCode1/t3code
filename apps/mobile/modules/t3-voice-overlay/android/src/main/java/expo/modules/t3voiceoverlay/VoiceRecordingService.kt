package expo.modules.t3voiceoverlay

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.annotation.RequiresApi

/** Keeps the microphone open while the screen is locked, for the length of one recording. */
class VoiceRecordingService : Service() {
  companion object {
    /** "stop" from the notification, "lost" when Android or a call ended the recording. */
    @Volatile var emit: ((String) -> Unit)? = null
    private const val CHANNEL_ID = "voice_recording"
    private const val NOTIFICATION_ID = 7813
    private const val STOP_ACTION = "stop"
    private const val START_TIMEOUT_MS = 5000L
    private val main = Handler(Looper.getMainLooper())
    private var pending: StartRequest? = null
    private var instance: VoiceRecordingService? = null

    private class StartRequest(val labels: Map<String, String>, val finish: (Boolean) -> Unit)

    fun start(activity: Activity, labels: Map<String, String>, done: (Boolean) -> Unit) {
      if (instance != null || pending != null) {
        done(false)
        return
      }
      val request = StartRequest(labels, done)
      pending = request
      val context = activity.applicationContext
      val intent = Intent(context, VoiceRecordingService::class.java)
      try {
        context.startForegroundService(intent)
        main.postDelayed({ settle(request, false) }, START_TIMEOUT_MS)
      } catch (_: RuntimeException) {
        settle(request, false)
      }
    }

    fun stop(context: Context) {
      // Android kills an app that stops a service before its startForeground, so onStartCommand ends it.
      pending?.let {
        settle(it, false)
        return
      }
      if (instance == null) return
      instance?.finish()
      context.stopService(Intent(context, VoiceRecordingService::class.java))
    }

    private fun settle(request: StartRequest, started: Boolean): Boolean {
      if (pending !== request) return false
      pending = null
      request.finish(started)
      return true
    }
  }

  private var finished = false
  private var callListener: Any? = null
  private var labels = emptyMap<String, String>()

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == STOP_ACTION && instance === this) {
      end(STOP_ACTION)
      return START_NOT_STICKY
    }
    val request = pending
    try {
      // Android requires the notification even when the start was cancelled on the way here.
      if (request != null) labels = request.labels
      val notification = notification(labels)
      if (Build.VERSION.SDK_INT >= 30) {
        startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
      if (request == null) {
        if (instance == null) stopSelf(startId)
        return START_NOT_STICKY
      }
      instance = this
      VoiceRecordingLease.set(this, true)
      if (Build.VERSION.SDK_INT >= 31) watchCalls()
      settle(request, true)
    } catch (_: RuntimeException) {
      finish()
      request?.let { settle(it, false) }
      stopSelf()
    }
    return START_NOT_STICKY
  }

  private fun notification(labels: Map<String, String>): Notification {
    val title = labels["title"] ?: ""
    val channel = NotificationChannel(CHANNEL_ID, title.ifEmpty { "Recording" }, NotificationManager.IMPORTANCE_LOW)
    requireNotNull(getSystemService(NotificationManager::class.java)).createNotificationChannel(channel)
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    val stop = PendingIntent.getService(
      this, 1, Intent(this, VoiceRecordingService::class.java).setAction(STOP_ACTION), flags
    )
    val builder = Notification.Builder(this, CHANNEL_ID)
      .setSmallIcon(android.R.drawable.ic_btn_speak_now)
      .setContentTitle(title)
      .setContentText(labels["text"] ?: "")
      .setWhen(System.currentTimeMillis())
      .setShowWhen(true)
      .setUsesChronometer(true)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .setOnlyAlertOnce(true)
      .setOngoing(true)
      .addAction(Notification.Action.Builder(null, labels["stop"] ?: "", stop).build())
    if (Build.VERSION.SDK_INT >= 31) {
      builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
    }
    VoiceAssistantLaunch.appIntent(this)?.let {
      builder.setContentIntent(PendingIntent.getActivity(this, 2, it, flags))
    }
    return builder.build()
  }

  // Android feeds an app silence during a call, so stop where the speech stopped.
  @RequiresApi(31)
  private fun watchCalls() {
    val audio = getSystemService(AudioManager::class.java) ?: return
    val listener = AudioManager.OnModeChangedListener { mode ->
      if (mode == AudioManager.MODE_IN_CALL || mode == AudioManager.MODE_IN_COMMUNICATION) end("lost")
    }
    audio.addOnModeChangedListener(mainExecutor, listener)
    callListener = listener
  }

  private fun end(reason: String) {
    if (finished) return
    finish()
    emit?.invoke(reason)
    stopSelf()
  }

  private fun finish() {
    finished = true
    if (Build.VERSION.SDK_INT >= 31) {
      (callListener as? AudioManager.OnModeChangedListener)?.let {
        getSystemService(AudioManager::class.java)?.removeOnModeChangedListener(it)
      }
    }
    callListener = null
    VoiceRecordingLease.set(this, false)
    if (instance === this) instance = null
  }

  override fun onDestroy() {
    if (!finished && instance === this) end("lost")
    stopForeground(STOP_FOREGROUND_REMOVE)
    super.onDestroy()
  }
}
