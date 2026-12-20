package expo.modules.t3voiceoverlay

import android.Manifest
import android.app.Activity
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
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.view.ContextThemeWrapper
import android.view.Display
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.widget.Button
import android.widget.Chronometer
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import expo.modules.audio.VoiceOverlayRecordingLease
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt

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

  private lateinit var windowManager: WindowManager
  private lateinit var windowContext: Context
  private var view: View? = null
  private var handleView: Button? = null
  private var headingView: TextView? = null
  private var liveClockView: Chronometer? = null
  private var params: WindowManager.LayoutParams? = null
  private var expanded = false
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
      handler.postDelayed(this, 1000)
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
      windowContext = ContextThemeWrapper(visualContext, android.R.style.Theme_Material)
      windowManager = requireNotNull(visualContext.getSystemService(WindowManager::class.java))
      render()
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

  private fun panelHeading() = listOf(
    label("title"), notificationStatus(), label("caption")
  ).filter(String::isNotBlank).joinToString("\n")

  private fun updateLiveClock() {
    val clock = liveClockView ?: return
    val startedAtMs = (snapshot["liveStartedAtMs"] as? Number)?.toLong()
    if (startedAtMs == null) {
      clock.stop()
      clock.visibility = View.GONE
    } else {
      clock.base = startedAtMs
      clock.visibility = View.VISIBLE
      clock.start()
    }
  }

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

  private fun dp(value: Int) = (windowContext.resources.displayMetrics.density * value).roundToInt()

  private fun button(label: String, action: () -> Unit) = Button(windowContext).apply {
    text = label
    minHeight = dp(48)
    isAllCaps = false
    setOnClickListener { action() }
  }

  private fun render() {
    liveClockView?.stop()
    liveClockView = null
    view?.let(windowManager::removeViewImmediate)
    view = null
    val outer = LinearLayout(windowContext).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(6), dp(6), dp(6), dp(6))
      background = GradientDrawable().apply {
        setColor(Color.rgb(38, 38, 42))
        cornerRadius = dp(24).toFloat()
      }
    }
    headingView = null
    val handle = button(if (expanded) label("collapseLabel") else notificationStatus()) {
      expanded = !expanded
      renderSafely()
    }
    handleView = handle
    outer.addView(handle)
    val limits = visibleBounds()
    if (expanded) {
      val scroll = ScrollView(windowContext).apply {
        isFillViewport = false
        layoutParams = LinearLayout.LayoutParams(
          minOf(dp(332), limits.width() - dp(20)).coerceAtLeast(dp(48)),
          minOf(dp(430), limits.height() - dp(138)).coerceAtLeast(dp(48))
        )
      }
      val content = LinearLayout(windowContext).apply { orientation = LinearLayout.VERTICAL }
      scroll.addView(content)
      val heading = TextView(windowContext).apply {
        text = panelHeading()
        ellipsize = android.text.TextUtils.TruncateAt.END
        maxLines = 6
        setTextColor(Color.WHITE)
        textSize = 16f
      }
      headingView = heading
      content.addView(heading)
      val clock = Chronometer(windowContext).apply {
        setTextColor(Color.WHITE)
        textSize = 16f
      }
      liveClockView = clock
      content.addView(clock)
      updateLiveClock()
      @Suppress("UNCHECKED_CAST")
      val controls = snapshot["controls"] as? List<Map<String, Any?>> ?: emptyList()
      val mediaActions = setOf("stopPlayback", "previous", "pause", "next")
      val transport = LinearLayout(windowContext).apply {
        orientation = LinearLayout.HORIZONTAL
        layoutDirection = View.LAYOUT_DIRECTION_LTR
        gravity = Gravity.CENTER
      }
      val primary = LinearLayout(windowContext).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER
      }
      for (control in controls) {
        val action = control["action"] as? String ?: continue
        val title = control["label"] as? String ?: continue
        val glyph = control["glyph"] as? String ?: title
        val command = button(glyph) { emit?.invoke(action) }.apply {
          contentDescription = title
          isEnabled = control["enabled"] == true
          setSingleLine(true)
          setPadding(0, 0, 0, 0)
          minimumWidth = 0
          minWidth = 0
          val size = ((control["size"] as? Number)?.toInt() ?: 56).coerceIn(56, 110)
          layoutParams = LinearLayout.LayoutParams(dp(size), dp(size)).apply {
            marginStart = dp(3)
            marginEnd = dp(3)
          }
          background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(when {
              !isEnabled -> Color.rgb(67, 67, 72)
              control["kind"] == "danger" -> Color.rgb(161, 17, 26)
              else -> Color.rgb(74, 74, 81)
            })
          }
          textSize = if (size > 56) 30f else 23f
          setTextColor(if (isEnabled) Color.WHITE else Color.LTGRAY)
        }
        (if (action in mediaActions) transport else primary).addView(command)
      }
      if (transport.childCount > 0) content.addView(transport)
      if (primary.childCount > 0) content.addView(primary)
      content.addView(button(label("openLabel"), ::openChat))
      content.addView(button(label("endLabel")) { end(END_ACTION) })
      outer.addView(scroll)
    } else {
      handle.maxWidth = minOf(dp(190), limits.width() - dp(20)).coerceAtLeast(dp(48))
      handle.maxLines = 2
    }
    val placement = params ?: WindowManager.LayoutParams(
      WindowManager.LayoutParams.WRAP_CONTENT,
      WindowManager.LayoutParams.WRAP_CONTENT,
      WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
      PixelFormat.TRANSLUCENT
    ).apply {
      gravity = Gravity.TOP or Gravity.LEFT
      x = limits.left + dp(16)
      y = limits.top + dp(96)
    }
    params = placement
    wireDrag(handle, outer, placement)
    windowManager.addView(outer, placement)
    view = outer
    outer.addOnLayoutChangeListener { _, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom ->
      if (right - left != oldRight - oldLeft || bottom - top != oldBottom - oldTop) {
        outer.post { move(outer, placement) }
      }
    }
    outer.post { move(outer, placement) }
  }

  private fun wireDrag(handle: Button, outer: View, placement: WindowManager.LayoutParams) {
    var downX = 0f
    var downY = 0f
    var originX = 0
    var originY = 0
    var moved = false
    val slop = android.view.ViewConfiguration.get(windowContext).scaledTouchSlop
    handle.setOnTouchListener { _, event ->
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          downX = event.rawX
          downY = event.rawY
          originX = placement.x
          originY = placement.y
          moved = false
        }
        MotionEvent.ACTION_MOVE -> {
          val dx = event.rawX - downX
          val dy = event.rawY - downY
          if (abs(dx) + abs(dy) > slop) moved = true
          if (moved) {
            placement.x = originX + dx.toInt()
            placement.y = originY + dy.toInt()
            move(outer, placement)
          }
        }
        MotionEvent.ACTION_UP -> if (!moved) handle.performClick()
      }
      true
    }
  }

  private fun visibleBounds(): Rect {
    if (Build.VERSION.SDK_INT < 30) {
      val metrics = windowContext.resources.displayMetrics
      return Rect(0, dp(24), metrics.widthPixels, metrics.heightPixels - dp(24))
    }
    val metrics = windowManager.currentWindowMetrics
    val insets = metrics.windowInsets.getInsetsIgnoringVisibility(
      WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout()
    )
    return Rect(
      insets.left, insets.top,
      metrics.bounds.width() - insets.right, metrics.bounds.height() - insets.bottom
    )
  }

  private fun move(target: View, placement: WindowManager.LayoutParams) {
    if (view !== target) return
    val bounds = visibleBounds()
    placement.x = placement.x.coerceIn(bounds.left, max(bounds.left, bounds.right - target.width))
    placement.y = placement.y.coerceIn(bounds.top, max(bounds.top, bounds.bottom - target.height))
    try {
      windowManager.updateViewLayout(target, placement)
    } catch (_: RuntimeException) {
      end("lost")
    }
  }

  private fun renderSafely() {
    try {
      render()
    } catch (_: RuntimeException) {
      end("lost")
    }
  }

  private fun applySnapshot(value: Map<String, Any?>) {
    if (snapshot == value || intentional) return
    val old = snapshot
    val previousStatus = notificationStatus()
    snapshot = value
    try {
      if (previousStatus != notificationStatus() || old["panelTitle"] != value["panelTitle"]) {
        notifications.notify(NOTIFICATION_ID, notification())
      }
      if ((old.keys + value.keys).any { key ->
        key !in setOf("status", "microphone", "microphoneLabel", "liveStartedAtMs", "caption", "title") &&
          old[key] != value[key]
      }) {
        render()
      } else {
        if (!expanded) handleView?.text = notificationStatus()
        headingView?.text = panelHeading()
        if (old["liveStartedAtMs"] != value["liveStartedAtMs"]) updateLiveClock()
      }
    } catch (_: RuntimeException) {
      end("lost")
    }
  }

  private fun openChat() {
    try {
      val intent = launchIntent() ?: return
      expanded = false
      renderSafely()
      startActivity(intent)
      emit?.invoke("open")
    } catch (_: RuntimeException) {
      end("lost")
    }
  }

  private fun end(action: String) {
    if (intentional) return
    intentional = true
    liveClockView?.stop()
    VoiceOverlayRecordingLease.active = false
    emit?.invoke(action)
    stopSelf()
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    if (instance === this && !intentional) renderSafely()
  }

  override fun onDestroy() {
    handler.removeCallbacksAndMessages(null)
    liveClockView?.stop()
    liveClockView = null
    if (instance === this) {
      instance = null
      VoiceOverlayRecordingLease.active = false
      if (!intentional) emit?.invoke("lost")
    }
    view?.let {
      try {
        windowManager.removeViewImmediate(it)
      } catch (_: RuntimeException) {}
    }
    view = null
    stopForeground(STOP_FOREGROUND_REMOVE)
    super.onDestroy()
  }
}
