package expo.modules.t3voiceoverlay

import android.accessibilityservice.AccessibilityService
import android.app.Activity
import android.app.AlertDialog
import android.app.KeyguardManager
import android.content.Intent
import android.graphics.PixelFormat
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

    fun ask(activity: Activity, title: String, key: String, done: (Boolean) -> Unit) {
      val service = active
      var started = false
      val dialog = AlertDialog.Builder(activity)
        .setTitle(activity.getString(R.string.t3_access_start, title))
        .setMessage(R.string.t3_access_detail)
        .setNegativeButton(R.string.t3_access_no, null)
        .setPositiveButton(if (service == null) R.string.t3_access_settings else R.string.t3_access_yes) { _,_ ->
          if (service == null) runCatching { activity.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
          else if (active === service) started = service.begin(key)
        }
        .create()
      dialog.setOnDismissListener { done(started) }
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
  private var confirmation: AlertDialog? = null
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
    confirmation?.dismiss()
    confirmation = null
    bar?.let { runCatching { manager.removeViewImmediate(it) } }
    bar = null
  }

  private fun begin(key: String): Boolean {
    if (lease != null || !awake()) return false
    val strip = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    val choose = Button(this).apply {
      setText(R.string.t3_access_choose)
      filterTouchesWhenObscured = true
      setOnClickListener {
        val pkg = rootInActiveWindow?.packageName?.toString() ?: return@setOnClickListener
        if (!valid(key) || pkg == packageName || pkg == "android" || pkg == "com.android.systemui") return@setOnClickListener
        if (tag != pkg) {
          tag = pkg
          text = getString(R.string.t3_access_share, pkg)
        } else {
          owner = pkg
          visibility = android.view.View.GONE
        }
      }
    }
    strip.addView(choose)
    strip.addView(Button(this).apply {
      setText(R.string.t3_access_stop)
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
      if (node.packageName?.toString() != owner || node.isPassword) continue
      if (node.isVisibleToUser && (node.isClickable || node.isEditable || node.isScrollable ||
          !node.text.isNullOrEmpty() || !node.contentDescription.isNullOrEmpty())) result.add(node)
      for (i in 0 until minOf(node.childCount,400 - queue.size)) node.getChild(i)?.let { queue.add(it) }
    }
    return result
  }

  fun execute(key: String, args: Map<String,Any?>, done: (String) -> Unit) {
    if (!valid(key)) { release(key); return done("Stopped") }
    val action = args["action"] as? String
    if (action == "status") return done(owner ?: "Waiting for local app selection")
    val pkg = owner ?: return done("Select an app on the phone first")
    val root = rootInActiveWindow
    if (root == null || root.packageName?.toString() != pkg) return done("Shared app is not in front")
    if (action == "snapshot") {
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
    val label = when(action) {
      "tap" -> R.string.t3_access_tap
      "scroll" -> R.string.t3_access_scroll
      "type" -> R.string.t3_access_type
      "back" -> R.string.t3_access_back
      else -> return done("Unsupported")
    }
    val text = (args["text"] as? String).orEmpty().take(500)
    val bounds = android.graphics.Rect().also(node::getBoundsInScreen)
    val original = node.text?.toString()
    val description = node.contentDescription?.toString()
    val deadline = SystemClock.elapsedRealtime() + 7000
    snapshot = null
    var result = "Declined"
    val dialog = AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
      .setTitle(getString(R.string.t3_access_allow, getString(label), pkg))
      .setMessage(listOfNotNull(original,description,if(action=="type") text else null).joinToString("\n"))
      .setNegativeButton(R.string.t3_access_no,null)
      .setPositiveButton(R.string.t3_access_yes) { _,_ ->
        val current = rootInActiveWindow
        if (!valid(key) || SystemClock.elapsedRealtime() >= deadline || current?.windowId != root.windowId ||
          current.packageName?.toString() != pkg || !node.refresh() || !node.isVisibleToUser || node.isPassword ||
          android.graphics.Rect().also(node::getBoundsInScreen) != bounds || node.packageName?.toString() != pkg ||
          node.text?.toString() != original || node.contentDescription?.toString() != description) {
          result = "Screen changed"
          return@setPositiveButton
        }
        val ok = when(action) {
          "tap" -> node.isClickable && node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
          "scroll" -> node.isScrollable && node.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
          "type" -> node.isEditable && node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,text)
          })
          else -> performGlobalAction(GLOBAL_ACTION_BACK)
        }
        result = if (ok) "Requested. Read a fresh snapshot to verify." else "Unavailable"
      }.create()
    dialog.window?.apply {
      setType(WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY)
      addFlags(WindowManager.LayoutParams.FLAG_SECURE or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE)
    }
    confirmation = dialog
    dialog.setOnDismissListener { confirmation = null; done(result) }
    dialog.show()
    main.postDelayed({ if (confirmation === dialog) dialog.dismiss() },7000)
  }
}
