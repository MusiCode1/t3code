package expo.modules.t3voiceoverlay

import android.accessibilityservice.AccessibilityService
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import android.util.Base64
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import java.io.ByteArrayOutputStream
import java.util.UUID

class SharedPhoneService : AccessibilityService() {
  companion object {
    internal var active: SharedPhoneService? = null
      private set

    @Volatile
    var onStateChanged: ((Map<String, Any?>) -> Unit)? = null

    fun state(): Map<String, Any?> {
      val service = active
      val sharing = service?.isSharing() == true
      val appPkg = if (sharing) service?.owner else null
      val appLabel = if (appPkg != null) service?.appLabel(appPkg) else null
      return mapOf(
        "accessibilityEnabled" to (service != null),
        "sharing" to sharing,
        "lease" to (if (sharing) service?.lease else null),
        "singleApp" to (sharing && service?.singleApp == true),
        "appPackage" to appPkg,
        "appLabel" to appLabel,
      )
    }

    fun startSharing(key: String, singleApp: Boolean): String {
      val service = active ?: return "needs_accessibility"
      return if (service.begin(key, singleApp)) "started" else "unavailable"
    }

    fun openAccessibilitySettings(context: Context): Boolean = runCatching {
      context.startActivity(
        Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      )
      true
    }.getOrDefault(false)

    fun pickCurrentApp(key: String): Boolean = active?.pickApp(key) == true

    fun stopSharing(key: String? = null) {
      active?.let { service ->
        if (key == null || key == service.lease) service.stop()
      }
    }
  }

  private val main = Handler(Looper.getMainLooper())
  private var lease: String? = null
  private var owner: String? = null
  private var snapshot: String? = null
  private var capturedAt = 0L
  private var nodes = listOf<AccessibilityNodeInfo>()
  private var singleApp = false
  private var snapshotWindow = -1
  private var snapshotPackage: String? = null
  private var screenReceiverRegistered = false

  private val screenOff = object : android.content.BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (intent.action == Intent.ACTION_SCREEN_OFF) stop()
    }
  }

  override fun onCreate() {
    super.onCreate()
    val filter = IntentFilter(Intent.ACTION_SCREEN_OFF)
    if (Build.VERSION.SDK_INT >= 33) registerReceiver(screenOff, filter, RECEIVER_NOT_EXPORTED)
    else @Suppress("UnspecifiedRegisterReceiverFlag") registerReceiver(screenOff, filter)
    screenReceiverRegistered = true
  }

  override fun onServiceConnected() {
    active = this
    notifyState()
  }

  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    if (lease != null && !awake()) stop()
  }

  override fun onInterrupt() = stop()

  override fun onDestroy() {
    if (screenReceiverRegistered) {
      runCatching { unregisterReceiver(screenOff) }
      screenReceiverRegistered = false
    }
    stop()
    if (active === this) active = null
    notifyState()
    super.onDestroy()
  }

  private fun awake() = getSystemService(KeyguardManager::class.java)?.isDeviceLocked == false &&
    getSystemService(PowerManager::class.java)?.isInteractive == true

  private fun isSharing() = lease != null && awake()

  fun valid(key: String) = lease == key && awake()

  fun release(key: String) {
    if (key == lease) stop()
  }

  private fun notifyState() {
    main.post { onStateChanged?.invoke(state()) }
  }

  private fun appLabel(pkg: String): String = runCatching {
    val info = packageManager.getApplicationInfo(pkg, 0)
    packageManager.getApplicationLabel(info).toString()
  }.getOrDefault(pkg)

  private fun stop() {
    val changed = lease != null || owner != null || singleApp
    lease = null
    owner = null
    singleApp = false
    snapshot = null
    nodes = emptyList()
    if (changed) notifyState()
  }

  private fun begin(key: String, restricted: Boolean): Boolean {
    if (lease != null || !awake()) return false
    lease = key
    owner = null
    singleApp = restricted
    snapshot = null
    nodes = emptyList()
    notifyState()
    return true
  }

  private fun pickApp(key: String): Boolean {
    if (!valid(key) || !singleApp) return false
    val pkg = rootInActiveWindow?.packageName?.toString() ?: return false
    if (pkg == packageName || pkg == "android" || pkg == "com.android.systemui") return false
    owner = pkg
    notifyState()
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
      for (i in 0 until minOf(node.childCount, 400 - queue.size)) node.getChild(i)?.let { queue.add(it) }
    }
    return result
  }

  fun execute(key: String, args: Map<String, Any?>, done: (Any) -> Unit) {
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
        "$i ${node.className} ${if (node.isEditable) "editable" else ""} ${if (node.isScrollable) "scrollable" else ""} $label"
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
    val ok = when (action) {
      "tap" -> node.isClickable && node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
      "scroll" -> node.isScrollable && node.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
      "type" -> node.isEditable && node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply {
        putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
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
                val scaled = Bitmap.createScaledBitmap(bitmap, maxOf(1, (bitmap.width * ratio).toInt()),
                  maxOf(1, (bitmap.height * ratio).toInt()), true)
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
