package expo.modules.t3voiceoverlay

import android.app.Activity
import android.app.KeyguardManager
import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.lang.ref.WeakReference
import kotlin.math.roundToInt
import org.json.JSONObject

internal object VoiceAssistantPanel {
  data class Request(val source: WeakReference<Activity>, val model: Map<String, Any?>)
  private var pending: Request? = null
  private var panel: WeakReference<VoiceAssistantPanelActivity>? = null

  fun show(source: Activity, model: Map<String, Any?>): Boolean {
    if (source.isFinishing || source.isDestroyed ||
      source.getSystemService(KeyguardManager::class.java)?.isDeviceLocked != false
    ) return false
    if (pending != null || panel?.get()?.isFinishing == false) return true
    val intent = Intent(source, VoiceAssistantPanelActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_MULTIPLE_TASK)
    return try {
      pending = Request(WeakReference(source), model)
      source.startActivity(intent)
      true
    } catch (_: RuntimeException) {
      pending = null
      false
    }
  }

  fun attach(activity: VoiceAssistantPanelActivity): Request? {
    val request = pending ?: return null
    pending = null
    panel = WeakReference(activity)
    return request
  }

  fun detach(activity: VoiceAssistantPanelActivity) {
    if (panel?.get() === activity) panel = null
  }

  fun isShowing(): Boolean =
    panel?.get()?.let { !it.isFinishing && !it.isDestroyed } == true || pending != null
}

class VoiceAssistantPanelActivity : Activity() {
  private lateinit var request: VoiceAssistantPanel.Request
  private var placed = false
  private var selected: Map<*, *>? = null
  private var choosing = false
  private var choiceSent = false
  private var dark = false
  private val panelTextColor get() = if (dark) Color.WHITE else Color.rgb(27, 24, 32)
  private val background get() = if (dark) Color.rgb(33, 30, 39) else Color.rgb(255, 253, 255)
  private val targets get() = (request.model["targets"] as? List<*>)?.filterIsInstance<Map<*, *>>().orEmpty()

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val next = VoiceAssistantPanel.attach(this)
    if (next == null || locked()) {
      finish()
      return
    }
    request = next
    dark = request.model["appearance"] == "dark"
    selected = targets.firstOrNull { it["initial"] == true }
    window.addFlags(WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL)
    window.setGravity(Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL)
    render()
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (!hasFocus || !::request.isInitialized || placed) return
    placed = true
    runCatching { request.source.get()?.moveTaskToBack(true) }
  }

  override fun onResume() {
    super.onResume()
    if (locked()) finish()
  }

  override fun onStop() {
    super.onStop()
    if (!isChangingConfigurations) finish()
  }

  override fun onDestroy() {
    VoiceAssistantPanel.detach(this)
    super.onDestroy()
  }

  private fun locked() = getSystemService(KeyguardManager::class.java)?.isDeviceLocked != false
  private fun dp(value: Int) = (value * resources.displayMetrics.density).roundToInt()
  private fun label(name: String) = request.model[name] as? String ?: ""

  private fun cardColor(fill: Int) = GradientDrawable().apply {
    setColor(fill)
    cornerRadius = dp(20).toFloat()
  }

  private fun LinearLayout.key(text: String, onClick: () -> Unit) {
    addView(Button(this@VoiceAssistantPanelActivity).apply {
      this.text = text
      setTextColor(panelTextColor)
      textSize = 14f
      isAllCaps = false
      minHeight = dp(48)
      maxLines = 2
      setOnClickListener {
        if (!locked() && !choiceSent) onClick()
      }
    }, LinearLayout.LayoutParams(-1, -2))
  }

  private fun LinearLayout.text(text: String, title: Boolean = false) {
    addView(TextView(this@VoiceAssistantPanelActivity).apply {
      this.text = text
      gravity = Gravity.CENTER
      setTextColor(panelTextColor)
      textSize = if (title) 18f else 14f
      setPadding(dp(6), dp(6), dp(6), dp(6))
      if (title && android.os.Build.VERSION.SDK_INT >= 28) isAccessibilityHeading = true
    })
  }

  private fun render() {
    val panel = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      layoutDirection = if (request.model["direction"] == "rtl") View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR
      setPadding(dp(12), dp(12), dp(12), dp(12))
      background = cardColor(this@VoiceAssistantPanelActivity.background)
      text(label("title"), true)
      val current = selected
      if (current != null && !choosing) {
        key(targetLabel(current)) { choose(current, "open") }
        if (current["blocked"] == true) {
          text(label("blocked"))
        } else {
          if (current["live"] == true) key(label("live")) { choose(current, "live") }
          if (current["read"] == true) key(label("read")) { choose(current, "read") }
        }
        val preferences = VoiceAssistantSettings.storage(this@VoiceAssistantPanelActivity)
        val pin = pinFor(current)
        val pinned = preferences.getString("pin", null) == pin
        key(label(if (pinned) "unpin" else "pin")) {
          preferences.edit().putString("pin", if (pinned) null else pin).apply()
          render()
        }
        key(label("choose")) { choosing = true; render() }
      } else {
        val list = LinearLayout(this@VoiceAssistantPanelActivity).apply {
          orientation = LinearLayout.VERTICAL
          targets.forEach { target ->
            key(targetLabel(target)) {
              selected = target
              choosing = false
              render()
            }
          }
        }
        val maxHeight = (resources.displayMetrics.heightPixels * 0.48).roundToInt()
        val rowsHeight = dp(54 * targets.size.coerceAtMost(12))
        addView(ScrollView(this@VoiceAssistantPanelActivity).apply { addView(list) },
          LinearLayout.LayoutParams(-1, minOf(maxHeight, rowsHeight)))
      }
      key(label("close")) { finish() }
    }
    val screen = resources.displayMetrics.widthPixels
    setContentView(panel)
    window.setLayout(minOf(dp(316), screen - dp(16)), WindowManager.LayoutParams.WRAP_CONTENT)
  }

  private fun targetLabel(target: Map<*, *>) = "${target["environmentLabel"]} · ${target["title"]}"

  private fun pinFor(target: Map<*, *>) =
    JSONObject().put("environmentId", target["environmentId"]).put("threadId", target["threadId"]).toString()

  private fun choose(target: Map<*, *>, mode: String) {
    val environmentId = target["environmentId"] as? String ?: return
    val threadId = target["threadId"] as? String ?: return
    val launch = VoiceAssistantLaunch.appIntent(this) ?: return
    choiceSent = true
    try {
      VoiceAssistantLaunch.select(environmentId, threadId, mode)
      startActivity(launch)
      finish()
    } catch (_: RuntimeException) {
      VoiceAssistantLaunch.clear()
      choiceSent = false
    }
  }
}
