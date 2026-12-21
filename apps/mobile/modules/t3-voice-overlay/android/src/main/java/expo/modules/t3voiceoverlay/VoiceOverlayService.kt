package expo.modules.t3voiceoverlay

import android.Manifest
import android.app.Activity
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.view.ContextThemeWrapper
import android.view.Display
import android.view.WindowManager
import expo.modules.audio.VoiceOverlayRecordingLease

class VoiceOverlayService : Service() {
  companion object {
    @Volatile var emit: ((String) -> Unit)? = null
    private const val CHANNEL_ID = "voice_overlay"
    private const val NOTIFICATION_ID = 7812
    private const val END_ACTION = "end"
    private var instance: VoiceOverlayService? = null
    private var pending: StartRequest? = null
    private val main = Handler(Looper.getMainLooper())

    private class StartRequest(val snapshot: Map<String, Any?>, val finish: (Boolean) -> Unit)

    fun start(activity: Activity, snapshot: Map<String, Any?>, done: (Boolean) -> Unit) {
      if (instance != null || pending != null) {
        done(false)
        return
      }
      val request = StartRequest(snapshot, done)
      pending = request
      val context = activity.applicationContext
      val intent = Intent(context, VoiceOverlayService::class.java)
      try {
        activity.startForegroundService(intent)
        main.postDelayed({
          if (pending === request) {
            finishStart(request, false)
            context.stopService(intent)
          }
        }, 5000)
      } catch (_: RuntimeException) {
        finishStart(request, false)
      }
    }

    fun showForAssistant(): Boolean {
      check(Looper.myLooper() == Looper.getMainLooper())
      val service = instance ?: return false
      if (service.intentional || emit == null || !Settings.canDrawOverlays(service) ||
        service.getSystemService(KeyguardManager::class.java)?.isDeviceLocked != false
      ) return false
      return service.withWindow(false) { setExpanded(true) }
    }

    fun update(snapshot: Map<String, Any?>) {
      main.post { instance?.applySnapshot(snapshot) }
    }

    fun stop(context: Context) {
      main.post {
        pending?.let { finishStart(it, false) }
        instance?.intentional = true
        VoiceOverlayRecordingLease.active = false
        context.stopService(Intent(context, VoiceOverlayService::class.java))
      }
    }

    private fun finishStart(request: StartRequest, success: Boolean) {
      if (pending !== request) return
      pending = null
      request.finish(success)
    }
  }

  private var overlayWindow: VoiceOverlayWindow? = null
  private var intentional = false
  private var snapshot: Map<String, Any?> = emptyMap()
  private val handler = Handler(Looper.getMainLooper())
  private val notifications get() = requireNotNull(getSystemService(NotificationManager::class.java))
  private val checkPermission = object : Runnable {
    override fun run() {
      if (
        !Settings.canDrawOverlays(this@VoiceOverlayService) ||
        checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED ||
        !notifications.areNotificationsEnabled() ||
        notifications.getNotificationChannel(CHANNEL_ID)?.importance == NotificationManager.IMPORTANCE_NONE
      ) {
        end("lost")
        return
      }
      withWindow(Unit) { refreshGeometry() }
      if (!intentional) handler.postDelayed(this, 1000)
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == END_ACTION) {
      end(END_ACTION)
      return START_NOT_STICKY
    }
    val request = pending
    if (request == null) {
      stopSelf()
      return START_NOT_STICKY
    }
    try {
      snapshot = request.snapshot
      val channel = NotificationChannel(CHANNEL_ID, label("panelTitle"), NotificationManager.IMPORTANCE_LOW)
      notifications.createNotificationChannel(channel)
      if (notifications.getNotificationChannel(CHANNEL_ID)?.importance == NotificationManager.IMPORTANCE_NONE) {
        throw SecurityException("Voice controls notification channel disabled")
      }
      val notification = notification()
      if (Build.VERSION.SDK_INT >= 30) {
        startForeground(
          NOTIFICATION_ID,
          notification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
        )
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
      if (!Settings.canDrawOverlays(this)) throw SecurityException("Overlay permission revoked")
      val visualContext = if (Build.VERSION.SDK_INT >= 30) {
        val displays = requireNotNull(getSystemService(DisplayManager::class.java))
        val display = requireNotNull(displays.getDisplay(Display.DEFAULT_DISPLAY))
        createDisplayContext(display).createWindowContext(
          WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY, null
        )
      } else {
        this
      }
      val windowContext = ContextThemeWrapper(visualContext, android.R.style.Theme_Material)
      val manager = requireNotNull(visualContext.getSystemService(WindowManager::class.java))
      overlayWindow = VoiceOverlayWindow(windowContext, manager, ::handleAction) { end("lost") }
      requireNotNull(overlayWindow).attach(VoiceOverlaySnapshot(snapshot))
      instance = this
      VoiceOverlayRecordingLease.active = true
      handler.post(checkPermission)
      finishStart(request, true)
    } catch (_: RuntimeException) {
      finishStart(request, false)
      intentional = true
      stopSelf()
    }
    return START_NOT_STICKY
  }

  private fun label(key: String) = snapshot[key] as? String ?: ""

  private fun notificationStatus() = listOf(label("microphoneLabel"), label("status"))
    .filter(String::isNotBlank).distinct().joinToString(" · ")

  private fun launchIntent(): Intent? = packageManager.getLaunchIntentForPackage(packageName)
    ?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)

  private fun notification(): Notification {
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    val endIntent = Intent(this, javaClass).setAction(END_ACTION)
    val builder = Notification.Builder(this, CHANNEL_ID)
      .setSmallIcon(android.R.drawable.ic_btn_speak_now)
      .setContentTitle(label("panelTitle"))
      .setContentText(notificationStatus())
      .setVisibility(Notification.VISIBILITY_PRIVATE)
      .setOnlyAlertOnce(true)
      .setOngoing(true)
      .addAction(
        Notification.Action.Builder(null, label("endLabel"), PendingIntent.getService(this, 1, endIntent, flags))
          .build()
      )
    launchIntent()?.let { builder.setContentIntent(PendingIntent.getActivity(this, 2, it, flags)) }
    return builder.build()
  }

  private fun <T> withWindow(fallback: T, operation: VoiceOverlayWindow.() -> T): T {
    val window = overlayWindow ?: return fallback
    return try {
      window.operation()
    } catch (_: RuntimeException) {
      end("lost")
      fallback
    }
  }

  private fun applySnapshot(value: Map<String, Any?>) {
    if (snapshot == value || intentional) return
    val previousTitle = label("panelTitle")
    val previousEnd = label("endLabel")
    val previousStatus = notificationStatus()
    snapshot = value
    withWindow(Unit) {
      if (previousStatus != notificationStatus() || previousTitle != label("panelTitle") ||
        previousEnd != label("endLabel")
      ) {
        notifications.notify(NOTIFICATION_ID, notification())
      }
      update(VoiceOverlaySnapshot(value))
    }
  }

  private fun handleAction(action: String) {
    if (intentional) return
    when (action) {
      "expand" -> {
        val shown = withWindow(false) { setExpanded(true) }
        if (!shown && !intentional) openChat()
      }
      "collapse" -> withWindow(Unit) { setExpanded(false) }
      "open" -> openChat()
      END_ACTION -> end(END_ACTION)
      else -> emit?.invoke(action)
    }
  }

  private fun openChat() {
    try {
      val intent = launchIntent() ?: return
      withWindow(Unit) { setExpanded(false) }
      if (intentional) return
      startActivity(intent)
      emit?.invoke("open")
    } catch (_: RuntimeException) {
      end("lost")
    }
  }

  private fun end(action: String) {
    if (intentional) return
    intentional = true
    VoiceOverlayRecordingLease.active = false
    emit?.invoke(action)
    stopSelf()
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    if (instance === this && !intentional) withWindow(Unit) { configurationChanged() }
  }

  override fun onDestroy() {
    handler.removeCallbacksAndMessages(null)
    if (instance === this) {
      instance = null
      VoiceOverlayRecordingLease.active = false
      if (!intentional) emit?.invoke("lost")
    }
    try {
      overlayWindow?.dispose()
    } catch (_: RuntimeException) {}
    overlayWindow = null
    stopForeground(STOP_FOREGROUND_REMOVE)
    super.onDestroy()
  }
}
