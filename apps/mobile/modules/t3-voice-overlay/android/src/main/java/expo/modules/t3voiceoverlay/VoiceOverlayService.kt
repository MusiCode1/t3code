package expo.modules.t3voiceoverlay

import android.Manifest
import expo.modules.audio.VoiceOverlayRecordingLease
import android.app.Activity
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.hardware.display.DisplayManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.view.ContextThemeWrapper
import android.view.Display
import android.view.WindowManager

class VoiceOverlayService : Service() {
  companion object {
    @Volatile var emit: ((String, String?) -> Unit)? = null
    @Volatile var onRecordingTick: ((String?) -> Unit)? = null
    @Volatile var onSubmitText: ((String, String?) -> Unit)? = null
    @Volatile var onReturnRequested: (() -> Unit)? = null
    private val returnRequests = VoiceOverlayReturnRequest()
    private const val LEASE = "overlay"
    private const val CHANNEL_ID = "voice_overlay"
    private const val NOTIFICATION_ID = 7812
    private const val END_ACTION = "end"
    internal const val EXTRA_SESSION = "expo.modules.t3voiceoverlay.SESSION"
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
      service.visible = true
      val expanded = service.withWindow(false) {
        setVisible(true)
        setExpanded(true)
      }
      if (expanded) emit?.invoke("assistantActivated", service.sessionId)
      if (!expanded && !service.intentional) service.openChat()
      return !service.intentional
    }

    fun setVisible(visible: Boolean, expanded: Boolean?) {
      val service = instance ?: return
      service.visible = visible
      service.withWindow(Unit) {
        setVisible(visible && !service.locked())
        expanded?.let { setExpanded(it) }
      }
    }

    fun openFromNotification(sessionId: String?) {
      val service = instance ?: return
      if (sessionId == null || sessionId != service.sessionId || service.locked()) return
      service.openChat()
    }

    fun update(snapshot: Map<String, Any?>) {
      main.post { instance?.applySnapshot(snapshot) }
    }

    fun updateAudioLevels(levels: FloatArray) {
      main.post { instance?.applyAudioLevels(levels) }
    }

    fun peekReturnRequest(): Map<String, Any>? {
      val now = SystemClock.elapsedRealtime()
      return returnRequests.peek(now)?.payload(now)
    }

    fun acknowledgeReturnRequest(id: String) = returnRequests.acknowledge(id)

    private fun cancelReturnRequest(sessionId: String) {
      if (returnRequests.cancel(sessionId)) runCatching { onReturnRequested?.invoke() }
    }

    fun stop(context: Context, sessionId: String? = null, cancelReturn: Boolean = false) {
      main.post {
        if (sessionId != null) {
          if (cancelReturn) cancelReturnRequest(sessionId)
          if (pending?.snapshot?.get("sessionId") != sessionId && instance?.sessionId != sessionId) return@post
        }
        pending?.let { finishStart(it, false) }
        instance?.intentional = true
        VoiceRecordingLease.set(LEASE, false)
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
  private var visible = true
  private var returnTarget: VoiceOverlayReturnTarget? = null
  private val calls = VoiceCallWatch(this) { VoiceRecordingService.emit?.invoke("lost") }
  private val sessionId get() = snapshot["sessionId"] as? String
  private val microphoneService get() = snapshot["microphoneService"] != false

  private fun locked() = getSystemService(KeyguardManager::class.java)?.isDeviceLocked != false

  private var screenReceiverRegistered = false
  private val screenReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (intent.action == Intent.ACTION_SCREEN_OFF) withWindow(Unit) { setVisible(false) }
    }
  }

  private val handler = Handler(Looper.getMainLooper())
  private var ticking = false
  private val recordingTickRunnable = object : Runnable {
    override fun run() {
      if (!ticking || intentional) return
      onRecordingTick?.invoke(sessionId)
      handler.postDelayed(this, 90L)
    }
  }

  private fun setRecording(recording: Boolean) {
    calls.set(recording)
    if (ticking == recording) return
    ticking = recording
    if (recording && !intentional) handler.post(recordingTickRunnable)
    else handler.removeCallbacks(recordingTickRunnable)
  }

  private val notifications get() = requireNotNull(getSystemService(NotificationManager::class.java))
  private val checkPermission = object : Runnable {
    override fun run() {
      if (
        !Settings.canDrawOverlays(this@VoiceOverlayService) ||
        (microphoneService &&
          checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) ||
        !notifications.areNotificationsEnabled() ||
        notifications.getNotificationChannel(CHANNEL_ID)?.importance == NotificationManager.IMPORTANCE_NONE
      ) {
        end("lost")
        return
      }
      withWindow(Unit) {
        setVisible(visible && !locked())
        refreshGeometry()
      }
      if (!intentional) handler.postDelayed(this, 1000)
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == END_ACTION) {
      val endingSession = intent.getStringExtra(EXTRA_SESSION)
      if (endingSession != null) cancelReturnRequest(endingSession)
      if (instance === this && endingSession != null && endingSession == sessionId) end(END_ACTION)
      else if (instance == null && pending == null) stopSelf()
      return START_NOT_STICKY
    }
    val request = pending
    if (request == null) {
      stopSelf()
      return START_NOT_STICKY
    }
    try {
      snapshot = request.snapshot
      returnTarget = VoiceOverlayReturnTarget.from(snapshot)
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
          ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK or
            (if (microphoneService) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0)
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
      overlayWindow = VoiceOverlayWindow(windowContext, manager, ::handleAction, ::handleSubmitText) { end("lost") }
      val initial = VoiceOverlaySnapshot(snapshot)
      requireNotNull(overlayWindow).attach(initial)
      setRecording(initial.isRecording)
      instance = this
      VoiceOverlayRecordingLease.mediaPlayback = true
      VoiceRecordingLease.set(LEASE, microphoneService)
      val screenOff = IntentFilter(Intent.ACTION_SCREEN_OFF)
      if (Build.VERSION.SDK_INT >= 33) registerReceiver(screenReceiver, screenOff, RECEIVER_NOT_EXPORTED)
      else @Suppress("UnspecifiedRegisterReceiverFlag") registerReceiver(screenReceiver, screenOff)
      screenReceiverRegistered = true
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

  private fun notificationStatus() = listOf(label("phoneShareNotice"), label("status"), label("caption"))
    .filter(String::isNotBlank).distinct().joinToString(" · ")

  private fun notification(): Notification {
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    val sessionUri = sessionId?.let { Uri.fromParts("t3-voice-overlay", it, null) }
    val endIntent = Intent(this, javaClass).setAction(END_ACTION)
      .setData(sessionUri).putExtra(EXTRA_SESSION, sessionId)
    val returnIntent = Intent(this, VoiceOverlayReturnActivity::class.java)
      .setData(sessionUri).putExtra(EXTRA_SESSION, sessionId)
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
    if (!locked()) builder.setContentIntent(PendingIntent.getActivity(this, 2, returnIntent, flags))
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

  private fun applyAudioLevels(levels: FloatArray) {
    if (intentional) return
    withWindow(Unit) { updateAudioLevels(levels) }
  }

  private fun applySnapshot(value: Map<String, Any?>) {
    if (snapshot == value || intentional || value["sessionId"] != sessionId) return
    if (sessionId == InstantAssistant.session) {
      VoiceOverlayReturnTarget.from(value)?.let { returnTarget = it }
      val state = value["kind"] as? String
      InstantAssistant.lockPanel?.status?.text = InstantAssistant.label(when {
        state == "saved" -> "saved"
        AssistantAudio.active -> "recording"
        state == "transcribing" || state == "sending" -> "sending"
        else -> "ready"
      })
    }
    val previousTitle = label("panelTitle")
    val previousEnd = label("endLabel")
    val previousStatus = notificationStatus()
    snapshot = value
    val next = VoiceOverlaySnapshot(value)
    setRecording(next.isRecording)
    withWindow(Unit) {
      if (previousStatus != notificationStatus() || previousTitle != label("panelTitle") ||
        previousEnd != label("endLabel")
      ) {
        notifications.notify(NOTIFICATION_ID, notification())
      }
      update(next)
    }
  }

  private fun handleSubmitText(text: String) {
    if (intentional || locked()) return
    onSubmitText?.invoke(text, sessionId)
  }

  private fun handleAction(action: String) {
    if (intentional || locked()) return
    if (sessionId == InstantAssistant.session && InstantAssistant.action(action)) return
    when (action) {
      "expand" -> {
        val shown = withWindow(false) { setExpanded(true) }
        if (!shown && !intentional) openChat()
      }
      "expandWrite" -> {
        val shown = withWindow(false) { setExpanded(true, focusInput = true) }
        if (!shown && !intentional) openChat()
      }
      "collapse" -> withWindow(Unit) { setExpanded(false) }
      "open" -> openChat()
      "record" -> if (!microphoneService) openChat() else emit?.invoke(action, sessionId)
      END_ACTION -> end(END_ACTION)
      else -> emit?.invoke(action, sessionId)
    }
  }

  private fun openChat() {
    try {
      val target = returnTarget ?: return
      val intent = VoiceAssistantLaunch.appIntent(this) ?: return
      visible = false
      withWindow(Unit) {
        setExpanded(false)
        setVisible(false)
      }
      if (intentional) return
      // Keep navigation available while Android replaces the activity and React mounts its root.
      returnRequests.request(target, SystemClock.elapsedRealtime())
      startActivity(intent)
      if (sessionId == InstantAssistant.session) { intentional = true; stopSelf() }
      runCatching { onReturnRequested?.invoke() }
    } catch (_: RuntimeException) {
      end("lost")
    }
  }

  private fun end(action: String) {
    if (intentional) return
    if (action == END_ACTION && sessionId != null && sessionId == InstantAssistant.session) InstantAssistant.cancelRecording()
    intentional = true
    sessionId?.let(::cancelReturnRequest)
    VoiceRecordingLease.set(LEASE, false)
    SharedPhoneService.stopSharing()
    emit?.invoke(action, sessionId)
    stopSelf()
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    if (instance === this && !intentional) withWindow(Unit) { configurationChanged(newConfig) }
  }

  override fun onDestroy() {
    setRecording(false)
    handler.removeCallbacksAndMessages(null)
    if (screenReceiverRegistered) unregisterReceiver(screenReceiver)
    if (instance === this) {
      InstantAssistant.closed(sessionId)
      instance = null
      VoiceOverlayRecordingLease.mediaPlayback = false
      VoiceRecordingLease.set(LEASE, false)
      if (!intentional) {
        SharedPhoneService.stopSharing()
        emit?.invoke("lost", sessionId)
      }
    }
    try {
      overlayWindow?.dispose()
    } catch (_: RuntimeException) {}
    overlayWindow = null
    stopForeground(STOP_FOREGROUND_REMOVE)
    super.onDestroy()
  }
}
