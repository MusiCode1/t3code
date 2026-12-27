package expo.modules.t3voiceoverlay

import android.view.KeyEvent
import android.accessibilityservice.AccessibilityServiceInfo.FLAG_REQUEST_FILTER_KEY_EVENTS
import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.graphics.Path
import android.graphics.Rect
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
import android.view.accessibility.AccessibilityWindowInfo
import java.io.ByteArrayOutputStream
import java.util.UUID

class SharedPhoneService : AccessibilityService() {
  companion object {
    private const val REQUESTED = "Requested. Read a fresh snapshot to verify."

    internal var active: SharedPhoneService? = null
      private set

    @Volatile
    var onStateChanged: ((Map<String, Any?>) -> Unit)? = null

    val presses = RecordPresses()
    fun connected() = active != null
    private var assigned = emptySet<Int>()
    private var handle: ((KeyEvent) -> Boolean)? = null

    fun recordButton(keys: Set<Int>, action: (KeyEvent) -> Boolean) {
      if (Looper.myLooper() != Looper.getMainLooper()) {
        Handler(Looper.getMainLooper()).post { if (handle === action) recordButton(keys, action) }
        return
      }
      assigned = keys
      handle = action.takeIf { keys.isNotEmpty() }
      active?.updateFilter()
    }

    fun state(): Map<String, Any?> {
      val service = active
      val assistant = PhoneNotifications.connected?.lease
      val sharing = service?.isSharing() == true
      val appPkg = if (sharing) service?.owner else null
      val appLabel = if (appPkg != null) service?.appLabel(appPkg) else null
      return mapOf(
        "accessibilityEnabled" to (service != null),
        "sharing" to sharing,
        "assistantLease" to assistant,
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
      PhoneNotifications.connected?.let { if (key == null || key == it.lease) it.end() }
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
    updateFilter()
    notifyState()
  }

  private fun updateFilter() {
    val info = serviceInfo ?: return
    val enabled = assigned.isNotEmpty() || presses.pending
    if (enabled == (info.flags and FLAG_REQUEST_FILTER_KEY_EVENTS != 0)) return
    info.flags = if (enabled) info.flags or FLAG_REQUEST_FILTER_KEY_EVENTS
      else info.flags and FLAG_REQUEST_FILTER_KEY_EVENTS.inv()
    serviceInfo = info
  }

  override fun onKeyEvent(event: KeyEvent): Boolean {
    if (event.action != KeyEvent.ACTION_DOWN && event.action != KeyEvent.ACTION_UP) return false
    val result = presses.decide(event.deviceId, event.keyCode, event.downTime,
      event.action == KeyEvent.ACTION_DOWN, event.repeatCount, event.keyCode in assigned &&
        RecordPresses.fresh(SystemClock.uptimeMillis(), event.eventTime))
    if (result == RecordPresses.Decision.FIRE) handle?.invoke(event)
    if (result == RecordPresses.Decision.CONSUME && !presses.pending && assigned.isEmpty()) {
      updateFilter()
    }
    return result != RecordPresses.Decision.PASS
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

  private fun blockedPackage(pkg: String) =
    pkg == packageName || pkg == "android" || pkg == "com.android.systemui"

  private fun activeAppRoot(): AccessibilityNodeInfo? {
    fun allowed(root: AccessibilityNodeInfo): Boolean {
      val pkg = root.packageName?.toString() ?: return false
      return !blockedPackage(pkg) && (!singleApp || owner == null || pkg == owner)
    }
    rootInActiveWindow?.takeIf(::allowed)?.let { return it }
    return windows.asSequence()
      .filter { it.type == AccessibilityWindowInfo.TYPE_APPLICATION }
      .sortedByDescending { it.layer }
      .mapNotNull { it.root }
      .firstOrNull { it.isVisibleToUser && allowed(it) }
  }

  private fun pickApp(key: String): Boolean {
    if (!valid(key) || !singleApp) return false
    val pkg = activeAppRoot()?.packageName?.toString() ?: return false
    owner = pkg
    notifyState()
    return true
  }

  private data class LaunchableApp(val label: String, val pkg: String, val activity: String) {
    override fun toString() = "$label ($pkg)"

    fun rank(query: String) = when {
      label.equals(query, true) || pkg.equals(query, true) -> 0
      label.startsWith(query, true) -> 1
      else -> 2
    }
  }

  private fun launcherIntent() = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)

  private fun launchableApps(query: String): List<LaunchableApp> =
    packageManager.queryIntentActivities(launcherIntent(), 0)
      .asSequence()
      .mapNotNull { result ->
        val info = result.activityInfo ?: return@mapNotNull null
        if (blockedPackage(info.packageName)) return@mapNotNull null
        LaunchableApp(result.loadLabel(packageManager).toString(), info.packageName, info.name)
      }
      .distinctBy { it.pkg }
      .filter { it.label.contains(query, true) || it.pkg.contains(query, true) }
      .sortedBy { it.label.lowercase() }
      .toList()

  private fun launch(key: String, intent: Intent, label: String, pkg: String): String {
    if (!valid(key)) return "Stopped"
    snapshot = null
    startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    return "Opened $label ($pkg). Read a fresh snapshot to verify."
  }

  private fun openApp(key: String, query: String): String {
    if (singleApp) return "Single-app mode does not allow opening other apps"
    if (query.isBlank()) return "Provide an app name or package in text"
    val missing = "App not found: $query. Try list_apps to see installed apps."
    if (blockedPackage(query)) return missing
    packageManager.getLaunchIntentForPackage(query)?.let {
      return launch(key, it, appLabel(query), query)
    }
    val matches = launchableApps(query).sortedBy { it.rank(query) }
    val best = matches.firstOrNull() ?: return missing
    if (matches.getOrNull(1)?.rank(query) == best.rank(query)) {
      return "Multiple apps match: " + matches.take(8).joinToString()
    }
    return launch(key, launcherIntent().setClassName(best.pkg, best.activity), best.label, best.pkg)
  }

  private fun listApps(query: String): String {
    if (singleApp) return "Single-app mode does not allow listing other apps"
    return launchableApps(query).take(80).joinToString("\n").take(23000)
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

  private fun ancestor(
    node: AccessibilityNodeInfo,
    pkg: String,
    matches: (AccessibilityNodeInfo) -> Boolean,
  ): AccessibilityNodeInfo? {
    var current = node
    repeat(6) {
      val parent = current.parent ?: return null
      if (parent.windowId != snapshotWindow || parent.packageName?.toString() != pkg) return null
      if (matches(parent)) return parent
      current = parent
    }
    return null
  }

  private fun gesture(
    key: String, window: Int, x: Float, y: Float, duration: Long, done: (Any) -> Unit,
    endX: Float = x, endY: Float = y,
  ) {
    // Gestures target screen coordinates, so a window covering the shared app could receive them.
    val target = windows.filter {
      Rect().also(it::getBoundsInScreen).contains(x.toInt(), y.toInt())
    }.maxByOrNull { it.layer }
    if (!valid(key) || (target != null && target.id != window) ||
      activeAppRoot()?.windowId != window) return done("Screen changed")
    val path = Path().apply {
      moveTo(x, y)
      if (endX != x || endY != y) lineTo(endX, endY)
    }
    val accepted = runCatching {
      val stroke = GestureDescription.StrokeDescription(path, 0L, duration)
      val gesture = GestureDescription.Builder().addStroke(stroke).build()
      dispatchGesture(gesture, object : GestureResultCallback() {
        override fun onCompleted(gestureDescription: GestureDescription) = done(REQUESTED)
        override fun onCancelled(gestureDescription: GestureDescription) = done("Unavailable")
      }, main)
    }.getOrDefault(false)
    if (!accepted) done("Unavailable")
  }

  private fun swipe(key: String, root: AccessibilityNodeInfo, text: String, done: (Any) -> Unit) {
    val bounds = Rect().also(root::getBoundsInScreen)
    if (bounds.isEmpty) {
      val display = resources.displayMetrics
      bounds.set(0, 0, display.widthPixels, display.heightPixels)
    }
    val x = bounds.exactCenterX()
    val y = bounds.exactCenterY()
    val dx = bounds.width() * 0.3f
    val dy = bounds.height() * 0.25f
    when (text.trim().lowercase()) {
      "left" -> gesture(key, root.windowId, x + dx, y, 280L, done, x - dx, y)
      "right" -> gesture(key, root.windowId, x - dx, y, 280L, done, x + dx, y)
      "down" -> gesture(key, root.windowId, x, y - dy, 280L, done, x, y + dy)
      else -> gesture(key, root.windowId, x, y + dy, 280L, done, x, y - dy)
    }
  }

  fun execute(key: String, args: Map<String, Any?>, done: (Any) -> Unit) {
    if (!valid(key)) { release(key); return done("Stopped") }
    val action = args["action"] as? String
    val text = (args["text"] as? String).orEmpty().take(500)
    if (action == "open_app" || action == "list_apps") {
      val result = runCatching {
        if (action == "open_app") openApp(key, text.trim()) else listApps(text.trim())
      }.getOrDefault("Unavailable")
      return done(result)
    }
    if (singleApp && owner == null) return done("Select an app on the phone first")
    val root = activeAppRoot()
      ?: return done(if (singleApp) "Shared app is not in front" else "Open another app")
    val pkg = root.packageName?.toString() ?: return done("No active app")
    if (action == "status") return done(pkg)
    if (action == "screenshot") return capture(key, root.windowId, pkg, done)
    if (action == "swipe") {
      snapshot = null
      return swipe(key, root, text, done)
    }
    if (action == "snapshot") {
      snapshotWindow = root.windowId
      snapshotPackage = pkg
      snapshot = UUID.randomUUID().toString()
      capturedAt = SystemClock.elapsedRealtime()
      nodes = visibleNodes(root)
      val summary = nodes.mapIndexed { i, node ->
        val label = (node.text ?: node.contentDescription ?: "").take(120)
        "$i ${node.className} ${if (node.isEditable) "editable" else ""} ${if (node.isScrollable) "scrollable" else ""} $label"
      }.joinToString("\n")
      return done("$pkg snapshot=$snapshot\n$summary".take(23000))
    }
    val id = snapshot ?: return done("Snapshot required")
    if (args["snapshot"] != id || SystemClock.elapsedRealtime() - capturedAt > 30000) return done("Stale snapshot")
    val node = if (action == "back") root else nodes.getOrNull((args["node"] as? Number)?.toInt() ?: -1)
      ?: return done("Unknown node")
    snapshot = null
    val bounds = Rect().also(node::getBoundsInScreen)
    val original = node.text?.toString()
    val description = node.contentDescription?.toString()
    if (snapshotWindow != root.windowId || snapshotPackage != pkg || node.windowId != snapshotWindow ||
      !node.refresh() || !node.isVisibleToUser || node.isPassword ||
      Rect().also(node::getBoundsInScreen) != bounds || node.packageName?.toString() != pkg ||
      node.text?.toString() != original || node.contentDescription?.toString() != description ||
      !valid(key) || activeAppRoot()?.windowId != snapshotWindow) return done("Screen changed")
    val ok = when (action) {
      "tap" -> {
        val clicked = (node.isClickable && node.performAction(AccessibilityNodeInfo.ACTION_CLICK)) ||
          ancestor(node, pkg) { it.isClickable }?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true
        if (!clicked && !bounds.isEmpty) {
          return gesture(key, snapshotWindow, bounds.centerX().toFloat(), bounds.centerY().toFloat(), 60L, done)
        }
        clicked
      }
      "scroll" -> {
        val scroll = when (text.trim().lowercase()) {
          "up", "back", "backward" -> AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
          else -> AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
        }
        val target = if (node.isScrollable) node else ancestor(node, pkg) { it.isScrollable }
        target?.performAction(scroll) == true
      }
      "type" -> node.isEditable && node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply {
        putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
      })
      "back" -> (!singleApp || rootInActiveWindow?.windowId == snapshotWindow) &&
        performGlobalAction(GLOBAL_ACTION_BACK)
      else -> false
    }
    done(if (ok) REQUESTED else "Unavailable")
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
              val current = activeAppRoot()
              if (!valid(key) || current?.windowId != window || current.packageName?.toString() != pkg)
                done("Screen changed")
              else done(image ?: failure)
            }
          }
        })
    }.onFailure { done(failure) }
  }
}
