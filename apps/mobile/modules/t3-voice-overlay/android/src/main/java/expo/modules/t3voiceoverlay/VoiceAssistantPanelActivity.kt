package expo.modules.t3voiceoverlay

import android.app.Activity
import android.app.KeyguardManager
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.text.TextUtils
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.facebook.react.bridge.ReactContext
import java.lang.ref.WeakReference
import kotlin.math.roundToInt
import org.json.JSONObject

internal object VoiceAssistantPanel {
  data class Request(
    val source: WeakReference<Activity>,
    var model: Map<String, Any?>,
    val refresh: VoiceAssistantPanelRefresh,
  )
  var onDismiss: (() -> Unit)? = null
  private var pending: Request? = null
  private var panel: WeakReference<VoiceAssistantPanelActivity>? = null

  fun show(source: Activity, model: Map<String, Any?>, reactContext: ReactContext): Boolean {
    if (source.isFinishing || source.isDestroyed ||
      source.getSystemService(KeyguardManager::class.java)?.isDeviceLocked != false
    ) return false
    if (pending != null || panel?.get()?.isFinishing == false) return true
    val intent = Intent(source, VoiceAssistantPanelActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_MULTIPLE_TASK)
    return try {
      pending = Request(WeakReference(source), model, VoiceAssistantPanelRefresh(reactContext))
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

  fun update(model: Map<String, Any?>) {
    pending?.model = model
    panel?.get()?.update(model)
  }

  fun awaitDismissal(panelId: String, resolve: () -> Unit) {
    panel?.get()?.awaitDismissal(panelId, resolve) ?: resolve()
  }

  fun detach(activity: VoiceAssistantPanelActivity) {
    if (panel?.get() === activity) {
      panel = null
      onDismiss?.invoke()
    }
  }

  fun isShowing(): Boolean =
    panel?.get()?.let { !it.isFinishing && !it.isDestroyed } == true || pending != null
}

class VoiceAssistantPanelActivity : Activity() {
  private lateinit var request: VoiceAssistantPanel.Request
  private var placed = false
  private var chosenPin: String? = null
  private var choosing = false
  private var choiceSent = false
  private val palette get() = voiceOverlayPalette(request.model["appearance"] == "dark")
  private val targets get() = (request.model["targets"] as? List<*>)?.filterIsInstance<Map<*, *>>().orEmpty()

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val next = VoiceAssistantPanel.attach(this)
    if (next == null) {
      finish()
      return
    }
    request = next
    if (locked() || !request.refresh.start()) {
      finish()
      return
    }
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
    if (::request.isInitialized) request.refresh.close()
    super.onDestroy()
  }

  internal fun awaitDismissal(panelId: String, resolve: () -> Unit) {
    if (isFinishing || isDestroyed) resolve() else request.refresh.awaitDismissal(panelId, resolve)
  }

  private fun locked() = getSystemService(KeyguardManager::class.java)?.isDeviceLocked != false
  private fun dp(value: Int) = (value * resources.displayMetrics.density).roundToInt()
  private fun label(name: String) = request.model[name] as? String ?: ""

  fun update(model: Map<String, Any?>) {
    if (choiceSent || isFinishing || request.model == model) return
    request.model = model
    render()
  }

  private fun shape(fill: Int, radius: Int) = GradientDrawable().apply {
    setColor(fill)
    cornerRadius = dp(radius).toFloat()
  }

  private fun action(text: String, color: Int, fill: Int, icon: String? = null, onClick: () -> Unit) =
    Button(this).apply {
      this.text = text
      setTextColor(color)
      textSize = 14f
      isAllCaps = false
      minWidth = 0
      minimumWidth = 0
      minHeight = dp(48)
      minimumHeight = dp(48)
      maxLines = 2
      ellipsize = TextUtils.TruncateAt.END
      stateListAnimator = null
      backgroundTintList = null
      background = RippleDrawable(
        ColorStateList.valueOf(0x2070678c), shape(fill, 16), shape(0xffffffff.toInt(), 16)
      )
      setPaddingRelative(dp(8), dp(6), dp(8), dp(6))
      if (icon != null) {
        setCompoundDrawablesRelativeWithIntrinsicBounds(VoiceOverlayIcon(icon, color, dp(22)), null, null, null)
      }
      setOnClickListener {
        if (!locked() && !choiceSent) onClick()
      }
    }

  private fun text(label: String, color: Int, size: Float, heading: Boolean = false) =
    TextView(this).apply {
      text = label
      gravity = Gravity.START or Gravity.CENTER_VERTICAL
      setTextColor(color)
      textSize = size
      if (heading) {
        setTypeface(typeface, Typeface.BOLD)
        if (android.os.Build.VERSION.SDK_INT >= 28) isAccessibilityHeading = true
      }
    }

  private fun LinearLayout.conversation(target: Map<*, *>, onClick: () -> Unit) {
    val button = action(
      "${target["title"]}\n${target["environmentLabel"]}",
      palette.text, palette.soft, "chat", onClick
    ).apply {
      maxLines = 3
      gravity = Gravity.START or Gravity.CENTER_VERTICAL
      compoundDrawablePadding = dp(8)
      setPaddingRelative(dp(12), dp(8), dp(12), dp(12))
    }
    addView(button, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(8) })
  }

  private fun render() {
    val colors = palette
    val transparent = android.graphics.Color.TRANSPARENT
    val panel = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      layoutDirection = if (request.model["direction"] == "rtl") View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR
      setPadding(dp(12), dp(8), dp(12), dp(12))
      background = shape(colors.surface, 24)
      val header = LinearLayout(this@VoiceAssistantPanelActivity).apply {
        gravity = Gravity.CENTER_VERTICAL
        val title = if (choosing) label("choose") else label("title")
        addView(text(title, colors.text, 18f, heading = true), LinearLayout.LayoutParams(0, -2, 1f))
        val close = ImageButton(this@VoiceAssistantPanelActivity).apply {
          contentDescription = label("close")
          setImageDrawable(VoiceOverlayIcon("close", colors.text, dp(22)))
          background = RippleDrawable(
            ColorStateList.valueOf(0x2070678c), shape(colors.soft, 24), shape(0xffffffff.toInt(), 24)
          )
          setOnClickListener { finish() }
        }
        addView(close, LinearLayout.LayoutParams(dp(48), dp(48)))
      }
      addView(header, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(8) })
      val current = targets.firstOrNull { target ->
        chosenPin?.let { pinFor(target) == it } ?: (target["initial"] == true)
      }
      if (current != null && !choosing) {
        conversation(current) { choose(current, "open") }
        if (current["blocked"] == true) {
          addView(text(label("blocked"), colors.muted, 14f))
        } else {
          val actions = LinearLayout(this@VoiceAssistantPanelActivity)
          if (current["live"] == true) {
            actions.addView(action(label("live"), colors.active, colors.activeBg, "mic") {
              choose(current, "live")
            }, LinearLayout.LayoutParams(0, -2, 1f))
          }
          if (current["read"] == true) {
            actions.addView(action(label("read"), colors.read, colors.readBg, "wave") {
              choose(current, "read")
            }, LinearLayout.LayoutParams(0, -2, 1f).apply {
              if (current["live"] == true) marginStart = dp(8)
            })
          }
          if (actions.childCount > 0) addView(actions, LinearLayout.LayoutParams(-1, -2))
        }
        val preferences = VoiceAssistantSettings.storage(this@VoiceAssistantPanelActivity)
        val pin = pinFor(current)
        val pinned = preferences.getString("pin", null) == pin
        addView(action(label(if (pinned) "unpin" else "pin"), colors.muted, transparent) {
          chosenPin = pin
          preferences.edit().putString("pin", if (pinned) null else pin).apply()
          render()
        }, LinearLayout.LayoutParams(-1, -2))
        addView(action(label("choose"), colors.muted, transparent) {
          choosing = true
          render()
        }, LinearLayout.LayoutParams(-1, -2))
      } else if (targets.isEmpty()) {
        addView(text(label("empty"), colors.muted, 14f).apply {
          accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        })
      } else {
        targets.forEach { target ->
          conversation(target) {
            chosenPin = pinFor(target)
            choosing = false
            render()
          }
        }
      }
    }
    val screen = resources.displayMetrics
    val scroll = object : ScrollView(this) {
      override fun onMeasure(width: Int, height: Int) {
        val maxHeight = (resources.displayMetrics.heightPixels * 0.72).roundToInt()
        val limit = if (View.MeasureSpec.getMode(height) == View.MeasureSpec.UNSPECIFIED) maxHeight
          else minOf(View.MeasureSpec.getSize(height), maxHeight)
        super.onMeasure(width, View.MeasureSpec.makeMeasureSpec(limit, View.MeasureSpec.AT_MOST))
      }
    }.apply {
      clipToOutline = true
      background = shape(colors.surface, 24)
      elevation = dp(6).toFloat()
      addView(panel)
    }
    setContentView(scroll)
    window.setLayout(minOf(dp(316), screen.widthPixels - dp(16)), WindowManager.LayoutParams.WRAP_CONTENT)
  }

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
