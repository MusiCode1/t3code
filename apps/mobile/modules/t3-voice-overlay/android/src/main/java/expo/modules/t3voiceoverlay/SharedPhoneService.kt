package expo.modules.t3voiceoverlay

import android.accessibilityservice.AccessibilityService
import android.app.Activity
import android.app.AlertDialog
import android.app.KeyguardManager
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.os.Build
import android.util.Base64
import java.io.ByteArrayOutputStream
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import android.view.Gravity
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Button
import android.widget.LinearLayout
import java.util.UUID

class SharedPhoneService : AccessibilityService() {
  companion object {
    internal var active: SharedPhoneService? = null
      private set

    fun ask(activity: Activity, title: String, key: String, singleApp: Boolean, done: (Boolean) -> Unit) {
      val service = active
      if (service != null) return done(service.begin(key, title, singleApp))
      val dialog = AlertDialog.Builder(activity)
        .setTitle(activity.getString(R.string.t3_access_start, title))
        .setMessage(R.string.t3_access_detail)
        .setNegativeButton(R.string.t3_access_no, null)
        .setPositiveButton(R.string.t3_access_settings) { _,_ ->
          runCatching { activity.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
        }
        .create()
      dialog.setOnDismissListener { done(false) }
      dialog.window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      dialog.show()
    }
  }

  private val main = Handler(Looper.getMainLooper())
  private val manager by lazy { requireNotNull(getSystemService(WindowManager::class.java)) }
  private var bar: LinearLayout? = null
  private var lease: String? = null
  private var owner: String? = null
  private var until = 0L
  private var snapshot: String? = null
  private var capturedAt = 0L
  private var nodes = listOf<AccessibilityNodeInfo>()
  private var singleApp = false
  private var snapshotWindow = -1
  private var snapshotPackage: String? = null
  private val expire = Runnable { stop() }

  private val screenOff = object : android.content.BroadcastReceiver() {
    override fun onReceive(context: android.content.Context, intent: Intent) {
      if (intent.action == Intent.ACTION_SCREEN_OFF) stop()
    }
  }

  override fun onCreate() {
    super.onCreate()
    registerReceiver(screenOff, android.content.IntentFilter(Intent.ACTION_SCREEN_OFF))
  }
  override fun onServiceConnected() { active = this }
  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    if (lease != null && !awake()) stop()
  }
  override fun onInterrupt() = stop()
  override fun onDestroy() {
    unregisterReceiver(screenOff)
    stop()
    if (active === this) active = null
    super.onDestroy()
  }

  private fun awake() = getSystemService(KeyguardManager::class.java)?.isDeviceLocked == false &&
    getSystemService(PowerManager::class.java)?.isInteractive == true

  fun valid(key: String) = lease == key && SystemClock.elapsedRealtime() < until && awake()
  fun release(key: String) { if (key == lease) stop() }

  private fun stop() {
    lease = null
    owner = null
    snapshot = null
    nodes = emptyList()
    main.removeCallbacks(expire)
    bar?.let { runCatching { manager.removeViewImmediate(it) } }
    bar = null
  }

  private fun begin(key: String, title: String, restricted: Boolean): Boolean {
    if (lease != null || !awake()) return false
    val strip = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    singleApp = restricted
    if (restricted) strip.addView(Button(this).apply {
      setText(R.string.t3_access_choose)
      filterTouchesWhenObscured = true
      setOnClickListener {
        val pkg = rootInActiveWindow?.packageName?.toString() ?: return@setOnClickListener
        if (!valid(key) || pkg == packageName || pkg == "android" || pkg == "com.android.systemui") return@setOnClickListener
        owner = pkg
        visibility = android.view.View.GONE
      }
    })
    strip.addView(Button(this).apply {
      text = getString(R.string.t3_access_stop, title.take(18))
      setOnClickListener { stop() }
    })
    val layout = WindowManager.LayoutParams(
      WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
      WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or
        WindowManager.LayoutParams.FLAG_SECURE, PixelFormat.TRANSLUCENT
    ).apply { gravity = Gravity.TOP or Gravity.END }
    if (runCatching { manager.addView(strip, layout) }.isFailure) return false
    bar = strip
    lease = key
    until = SystemClock.elapsedRealtime() + 120000
    main.postDelayed(expire, 120000)
    return true
  }

  private fun visibleNodes(root: AccessibilityNodeInfo): List<AccessibilityNodeInfo> {
    val result = mutableListOf<AccessibilityNodeInfo>()
    val queue = ArrayDeque<AccessibilityNodeInfo>()
    queue.add(root)
    var visited = 0
    while (queue.isNotEmpty() && visited++ < 400 && result.size < 200) {
      val node = queue.removeFirst()
      if (node.packageName != root.packageName || node.isPassword) continue
      if (node.isVisibleToUser && (node.isClickable || node.isEditable || node.isScrollable ||
          !node.text.isNullOrEmpty() || !node.contentDescription.isNullOrEmpty())) result.add(node)
      for (i in 0 until minOf(node.childCount,400 - queue.size)) node.getChild(i)?.let { queue.add(it) }
    }
    return result
  }

  fun execute(key: String, args: Map<String,Any?>, done: (Any) -> Unit) {
    if (!valid(key)) { release(key); return done("Stopped") }
    val action = args["action"] as? String
    if (singleApp && owner == null) return done("Select an app on the phone first")
    val root = rootInActiveWindow ?: return done("No active window")
    val pkg = root.packageName?.toString() ?: return done("No active app")
    if (singleApp && pkg != owner) return done("Shared app is not in front")
    if (pkg == packageName || pkg == "android" || pkg == "com.android.systemui")
      return done("Open another app")
    if (action == "status") return done(pkg)
    if (action == "screenshot") return capture(key, root.windowId, pkg, done)
    if (action == "snapshot") {
      snapshotWindow = root.windowId
      snapshotPackage = pkg
      snapshot = UUID.randomUUID().toString()
      capturedAt = SystemClock.elapsedRealtime()
      nodes = visibleNodes(root)
      val text = nodes.mapIndexed { i, node ->
        val label = (node.text ?: node.contentDescription ?: "").take(120)
        "$i ${node.className} ${if(node.isEditable) "editable" else ""} ${if(node.isScrollable) "scrollable" else ""} $label"
      }.joinToString("\n")
      return done("$pkg snapshot=$snapshot\n$text".take(23000))
    }
    val id = snapshot ?: return done("Snapshot required")
    if (args["snapshot"] != id || SystemClock.elapsedRealtime() - capturedAt > 30000) return done("Stale snapshot")
    val node = if (action == "back") root else nodes.getOrNull((args["node"] as? Number)?.toInt() ?: -1)
      ?: return done("Unknown node")
    snapshot = null
    val text = (args["text"] as? String).orEmpty().take(500)
    val bounds = android.graphics.Rect().also(node::getBoundsInScreen)
    val original = node.text?.toString()
    val description = node.contentDescription?.toString()
    if (snapshotWindow != root.windowId || snapshotPackage != pkg || node.windowId != snapshotWindow ||
      !node.refresh() || !node.isVisibleToUser || node.isPassword ||
      android.graphics.Rect().also(node::getBoundsInScreen) != bounds || node.packageName?.toString() != pkg ||
      node.text?.toString() != original || node.contentDescription?.toString() != description ||
      !valid(key) || rootInActiveWindow?.windowId != snapshotWindow) return done("Screen changed")
    val ok = when(action) {
      "tap" -> node.isClickable && node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
      "scroll" -> node.isScrollable && node.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
      "type" -> node.isEditable && node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply {
        putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,text)
      })
      "back" -> performGlobalAction(GLOBAL_ACTION_BACK)
      else -> false
    }
    done(if (ok) "Requested. Read a fresh snapshot to verify." else "Unavailable")
  }

  private fun capture(key: String, window: Int, pkg: String, done: (Any) -> Unit) {
    if (Build.VERSION.SDK_INT < 34) return done("Window capture requires Android 14")
    val failure = "Window capture unavailable"
    runCatching {
      takeScreenshotOfWindow(window, java.util.concurrent.ForkJoinPool.commonPool(),
        object : TakeScreenshotCallback {
          override fun onFailure(errorCode: Int) { main.post { done("$failure ($errorCode)") } }
          override fun onSuccess(result: ScreenshotResult) {
            val image = runCatching {
              result.hardwareBuffer.use { buffer ->
                val hardware = requireNotNull(Bitmap.wrapHardwareBuffer(buffer, result.colorSpace))
                val bitmap = try { requireNotNull(hardware.copy(Bitmap.Config.ARGB_8888, false)) }
                  finally { hardware.recycle() }
                val ratio = minOf(1.0, 1600.0 / maxOf(bitmap.width, bitmap.height))
                val scaled = Bitmap.createScaledBitmap(bitmap, maxOf(1,(bitmap.width * ratio).toInt()),
                  maxOf(1,(bitmap.height * ratio).toInt()), true)
                if (scaled !== bitmap) bitmap.recycle()
                try {
                  val out = ByteArrayOutputStream()
                  for (quality in listOf(85, 65, 45)) {
                    out.reset()
                    check(scaled.compress(Bitmap.CompressFormat.JPEG, quality, out))
                    if (out.size() <= 600000) break
                  }
                  check(out.size() <= 600000)
                  mapOf("message" to pkg, "screenshot" to mapOf("mimeType" to "image/jpeg",
                    "width" to scaled.width, "height" to scaled.height,
                    "data" to Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)))
                } finally { scaled.recycle() }
              }
            }.getOrNull()
            main.post {
              val current = rootInActiveWindow
              if (!valid(key) || current?.windowId != window || current.packageName?.toString() != pkg)
                done("Screen changed")
              else done(image ?: failure)
            }
          }
        })
    }.onFailure { done(failure) }
  }
}
