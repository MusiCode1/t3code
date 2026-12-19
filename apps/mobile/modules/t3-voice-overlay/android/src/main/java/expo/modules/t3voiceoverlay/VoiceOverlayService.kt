package expo.modules.t3voiceoverlay

import android.app.*
import android.content.*
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.PixelFormat
import android.os.*
import android.provider.Settings
import android.view.*
import android.widget.*
import kotlin.math.*

class VoiceOverlayService : Service() {
  companion object {
    var emit: ((String) -> Unit)? = null
    private var instance: VoiceOverlayService? = null
    private var pending: ((Boolean) -> Unit)? = null
    private val handler = Handler(Looper.getMainLooper())
    fun start(activity: Activity, done: (Boolean) -> Unit) {
      handler.post {
        if (instance != null) { done(true); return@post }
        if (pending != null) { done(false); return@post }
        pending = done
        try {
          activity.startForegroundService(Intent(activity, VoiceOverlayService::class.java))
          handler.postDelayed({ if (pending === done) { pending = null; done(false); activity.stopService(Intent(activity, VoiceOverlayService::class.java)) } }, 5000)
        } catch (_: Exception) { pending = null; done(false) }
      }
    }
    fun update(value: Map<String, Any?>) { handler.post { instance?.applySnapshot(value) } }
    private fun finishStart(success: Boolean) { val callback = pending; pending = null; callback?.invoke(success) }
  }
  private lateinit var wm: WindowManager
  private var view: View? = null
  private var params: WindowManager.LayoutParams? = null
  private var expanded = false
  private var intentional = false
  private var snapshot: Map<String, Any?> = emptyMap()
  private val handler = Handler(Looper.getMainLooper())
  private val checkPermission = object : Runnable {
    override fun run() {
      if (!Settings.canDrawOverlays(this@VoiceOverlayService)) { lost(); return }
      handler.postDelayed(this, 1000)
    }
  }
  override fun onBind(intent: Intent?): IBinder? = null
  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == "end") { emit?.invoke("end"); intentional = true; stopSelf(); return START_NOT_STICKY }
    if (intent?.action == "open") { openChat(); return START_NOT_STICKY }
    if (pending == null) { stopSelf(); return START_NOT_STICKY }
    try {
      val channel = NotificationChannel("voice_overlay", "Voice controls", NotificationManager.IMPORTANCE_LOW)
      getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
      val notification = notification()
      if (Build.VERSION.SDK_INT >= 29) startForeground(7812, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
      else startForeground(7812, notification)
      if (!Settings.canDrawOverlays(this)) throw SecurityException("Overlay permission revoked")
      wm = getSystemService(WINDOW_SERVICE) as WindowManager
      instance = this
      render()
      handler.post(checkPermission)
      finishStart(true)
    } catch (_: Exception) { finishStart(false); intentional = true; stopSelf() }
    return START_NOT_STICKY
  }
  private fun notification(): Notification {
    val end = PendingIntent.getService(this, 1, Intent(this, javaClass).setAction("end"), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    val open = PendingIntent.getActivity(this, 2, packageManager.getLaunchIntentForPackage(packageName)!!.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    return Notification.Builder(this, "voice_overlay").setSmallIcon(android.R.drawable.ic_btn_speak_now)
      .setContentTitle(snapshot["title"] as? String ?: "Voice controls")
      .setContentText(snapshot["status"] as? String ?: "Voice controls active")
      .setContentIntent(open).setOngoing(true).addAction(Notification.Action.Builder(null, snapshot["endLabel"] as? String ?: "End", end).build()).build()
  }
  private fun dp(n: Int) = (resources.displayMetrics.density * n).roundToInt()
  private fun button(label: String, action: () -> Unit): Button = Button(this).apply {
    text = label; contentDescription = label; minHeight = dp(56); setOnClickListener { action() }
  }
  private fun render() {
    val old = view
    if (old != null) { wm.removeViewImmediate(old); view = null }
    val layout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(8), dp(8), dp(8), dp(8)); setBackgroundColor(Color.rgb(38, 38, 42)) }
    val handle = button(if (expanded) (snapshot["collapseLabel"] as? String ?: "Collapse") else (snapshot["status"] as? String ?: "Voice")) { expanded = !expanded; renderSafely() }
    layout.addView(handle)
    if (expanded) {
      val title = TextView(this).apply { text = listOfNotNull(snapshot["panelTitle"], snapshot["title"], snapshot["status"], snapshot["microphone"]).joinToString(" · "); setTextColor(Color.WHITE); textSize = 16f }
      layout.addView(title)
      @Suppress("UNCHECKED_CAST")
      val controls = snapshot["controls"] as? List<Map<String, Any?>> ?: emptyList()
      for (control in controls) {
        val action = control["action"] as? String ?: continue
        val label = control["label"] as? String ?: continue
        val b = button(label) { emit?.invoke(action); if (action == "end") { intentional = true; stopSelf() } }
        b.isEnabled = control["enabled"] as? Boolean ?: false
        b.minHeight = dp(((control["size"] as? Number)?.toInt() ?: 56).coerceIn(56, 110))
        if (control["kind"] == "danger") b.setTextColor(Color.RED)
        layout.addView(b)
      }
      layout.addView(button(snapshot["openLabel"] as? String ?: "Open chat") { openChat() })
      layout.addView(button(snapshot["endLabel"] as? String ?: "End") { emit?.invoke("end"); intentional = true; stopSelf() })
    }
    val p = params ?: WindowManager.LayoutParams(WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN, PixelFormat.TRANSLUCENT).apply { gravity = Gravity.TOP or Gravity.LEFT; x = dp(16); y = dp(100) }
    params = p
    var downX = 0f; var downY = 0f; var originX = 0; var originY = 0; var moved = false
    handle.setOnTouchListener { _, event ->
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> { downX = event.rawX; downY = event.rawY; originX = p.x; originY = p.y; moved = false; true }
        MotionEvent.ACTION_MOVE -> { val dx = event.rawX - downX; val dy = event.rawY - downY; if (abs(dx) + abs(dy) > dp(8)) moved = true; if (moved) { p.x = originX + dx.toInt(); p.y = originY + dy.toInt(); clamp(); try { wm.updateViewLayout(layout, p) } catch (_: Exception) { lost() } }; true }
        MotionEvent.ACTION_UP -> { if (!moved) handle.performClick(); true }
        else -> false
      }
    }
    wm.addView(layout, p); view = layout
    layout.post { clamp(); try { wm.updateViewLayout(layout, p) } catch (_: Exception) { lost() } }
  }
  private fun clamp() {
    val p = params ?: return
    val metrics = resources.displayMetrics
    val rect = android.graphics.Rect()
    if (Build.VERSION.SDK_INT >= 30) {
      val bounds = wm.currentWindowMetrics
      val insets = bounds.windowInsets.getInsetsIgnoringVisibility(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
      rect.set(insets.left, insets.top, bounds.bounds.width() - insets.right, bounds.bounds.height() - insets.bottom)
    } else rect.set(0, 0, metrics.widthPixels, metrics.heightPixels)
    p.x = p.x.coerceIn(rect.left, max(rect.left, rect.right - (view?.width ?: dp(56))))
    p.y = p.y.coerceIn(rect.top, max(rect.top, rect.bottom - (view?.height ?: dp(56))))
  }
  private fun renderSafely() { try { render() } catch (_: Exception) { lost() } }
  private fun applySnapshot(value: Map<String, Any?>) { snapshot = value; try { getSystemService(NotificationManager::class.java).notify(7812, notification()); render() } catch (_: Exception) { lost() } }
  private fun openChat() { emit?.invoke("open"); try { packageManager.getLaunchIntentForPackage(packageName)?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)?.let { startActivity(it) } } catch (_: Exception) { lost() } }
  private fun lost() { if (!intentional) { intentional = true; emit?.invoke("lost"); stopSelf() } }
  override fun onConfigurationChanged(newConfig: Configuration) { super.onConfigurationChanged(newConfig); renderSafely() }
  override fun onDestroy() {
    handler.removeCallbacksAndMessages(null)
    if (!intentional && instance === this) emit?.invoke("lost")
    if (instance === this) instance = null
    view?.let { try { wm.removeViewImmediate(it) } catch (_: Exception) {} }; view = null
    finishStart(false)
    super.onDestroy()
  }
}
