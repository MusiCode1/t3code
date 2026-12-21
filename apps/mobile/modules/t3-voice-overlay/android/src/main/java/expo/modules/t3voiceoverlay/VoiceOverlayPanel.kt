package expo.modules.t3voiceoverlay

import android.content.Context
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.Chronometer
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.roundToInt

internal class VoiceOverlaySnapshot(private val data: Map<String, Any?>) {
  data class Control(val action: String, val intent: String, val label: String, val enabled: Boolean)

  fun text(key: String) = data[key] as? String ?: ""
  fun time(key: String) = (data[key] as? Number)?.toLong()
  val controls = (data["controls"] as? List<*>)?.mapNotNull { item ->
    val fields = item as? Map<*, *> ?: return@mapNotNull null
    val action = fields["action"] as? String ?: return@mapNotNull null
    val label = fields["label"] as? String ?: return@mapNotNull null
    val intent = fields["intent"] as? String ?: when {
      action == "record" && text("microphone") == "active" -> "sendRecording"
      action == "mute" && text("microphone") == "muted" -> "unmute"
      action == "pause" && fields["glyph"] == "▶" -> "resumeReading"
      else -> action
    }
    Control(action, intent, label, fields["enabled"] == true)
  }.orEmpty()
  val isLive = controls.any { it.action == "liveStart" || it.action == "liveEnd" || it.action == "mute" }
  val isRecording = controls.any { it.intent == "sendRecording" }
}

internal class VoiceOverlayPanel(
  context: Context,
  private val form: Form,
  private val onAction: (String) -> Unit
) : LinearLayout(context) {
  enum class Form { BAR, FULL, SHORT }

  private data class Palette(
    val surface: Int, val text: Int, val soft: Int, val muted: Int,
    val active: Int, val activeBg: Int, val read: Int, val readBg: Int
  )

  private inner class Key(val container: LinearLayout, val icon: ImageButton, val label: TextView?) {
    var control: VoiceOverlaySnapshot.Control? = null
    var colors: Pair<Int, Int>? = null
    var symbol: String? = null
  }

  private val keys = mutableMapOf<String, Key>()
  private val bar = form == Form.BAR
  private val short = form == Form.SHORT
  private val status = text(if (bar) 13f else 15f, if (bar) 1 else 2, bold = true).apply {
    accessibilityLiveRegion = ACCESSIBILITY_LIVE_REGION_POLITE
    minLines = if (bar) 1 else 2
  }
  private val clock = Chronometer(context).apply {
    typeface = Typeface.MONOSPACE
    textSize = 12f
    gravity = Gravity.CENTER
    textDirection = TEXT_DIRECTION_LTR
    setSingleLine()
    visibility = GONE
  }
  private var clockStart: Long? = null
  private val target = Button(context).apply {
    isAllCaps = false
    textSize = 14f
    maxLines = 1
    ellipsize = TextUtils.TruncateAt.END
    minHeight = dp(48)
    minimumHeight = dp(48)
    setPadding(dp(8), 0, dp(8), 0)
    setOnClickListener { onAction("open") }
  }
  private val caption = text(13f, 1).apply { minLines = 1 }
  private val wave = ImageView(context).apply { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO }
  private val primary = row()
  private val media = LinearLayout(context).apply { layoutDirection = LAYOUT_DIRECTION_LTR }
  val handle = LinearLayout(context).apply {
    orientation = VERTICAL
    gravity = Gravity.CENTER
    if (bar) {
      isFocusable = true
      setOnClickListener { onAction("expand") }
    } else {
      importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
    }
  }
  val toggle: View
  private var darkMode: Boolean? = null
  private var palette = palette(false)

  init {
    orientation = if (bar) HORIZONTAL else VERTICAL
    gravity = Gravity.CENTER
    elevation = dp(6).toFloat()
    val pad = dp(if (bar) 6 else 8)
    setPadding(pad, pad, pad, pad)
    val heading = row().apply {
      addView(wave, LayoutParams(dp(18), dp(18)))
      addView(status, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
    }
    if (!bar) {
      val grip = View(context).apply { alpha = 0.4f }
      handle.addView(grip, LayoutParams(dp(28), dp(3)))
      grip.background = shape(Color.GRAY, 2)
    }
    handle.addView(heading, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
    handle.addView(clock)
    if (bar) {
      toggle = handle
      addView(handle, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
      minimumHeight = dp(64)
      for (action in listOf("mute", "liveStart", "liveEnd", "pause", "record", "cancelRecording", "end")) {
        addKey(this, action, 48)
      }
    } else {
      val top = row()
      addKey(top, "collapse", 48)
      toggle = keys.getValue("collapse").icon
      handle.minimumHeight = dp(48)
      top.addView(handle, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
      addKey(top, "end", 48)
      addView(top, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
      addView(target, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
      if (!short) addView(caption, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
      val actions = row()
      val first = row().apply { layoutDirection = LAYOUT_DIRECTION_LTR }
      val second = if (short) row().apply { layoutDirection = LAYOUT_DIRECTION_LTR } else first
      addKey(first, "stopPlayback", if (short) 48 else 56)
      addKey(first, "previous", if (short) 48 else 56)
      addKey(second, "pause", if (short) 48 else 56)
      addKey(second, "next", if (short) 48 else 56)
      media.orientation = VERTICAL
      media.addView(first)
      if (short) media.addView(second)
      for (action in listOf("mute", "liveEnd", "liveStart", "record", "cancelRecording")) {
        addKey(primary, action, if (short) 48 else if (action == "record" || action == "cancelRecording") 96 else 88, labeled = true)
      }
      if (short) {
        actions.addView(media)
        actions.addView(primary, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
        addView(actions, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
      } else {
        addView(media)
        addView(primary, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
      }
    }
  }

  private fun dp(value: Int) = (value * resources.displayMetrics.density).roundToInt()
  private fun row() = LinearLayout(context).apply { gravity = Gravity.CENTER }
  private fun text(size: Float, lines: Int, bold: Boolean = false) = TextView(context).apply {
    textSize = size
    maxLines = lines
    ellipsize = TextUtils.TruncateAt.END
    gravity = Gravity.CENTER
    if (bold) setTypeface(typeface, Typeface.BOLD)
  }

  private fun shape(color: Int, radius: Int) = GradientDrawable().apply {
    setColor(color)
    cornerRadius = dp(radius).toFloat()
  }

  private fun palette(dark: Boolean) = if (dark) {
    Palette(0xff242434.toInt(), 0xfff8f6ff.toInt(), 0xff39394d.toInt(), 0xffccc7de.toInt(),
      0xff98e8c8.toInt(), 0xff204b3f.toInt(), 0xffe6dfff.toInt(), 0xff554689.toInt())
  } else {
    Palette(0xfffdfbff.toInt(), 0xff211d37.toInt(), 0xffeeeaf6.toInt(), 0xff554f68.toInt(),
      0xff085843.toInt(), 0xffc7eedf.toInt(), 0xff38276d.toInt(), 0xffe2d9ff.toInt())
  }

  private fun addKey(row: LinearLayout, action: String, diameter: Int, labeled: Boolean = false) {
    val size = dp(diameter)
    val key = LinearLayout(context).apply {
      orientation = VERTICAL
      gravity = Gravity.CENTER
    }
    val button = ImageButton(context).apply {
      setPadding(0, 0, 0, 0)
      scaleType = ImageView.ScaleType.CENTER
      minimumWidth = 0
      minimumHeight = 0
      stateListAnimator = null
      setOnClickListener { onAction(action) }
    }
    key.addView(button, LayoutParams(size, size))
    val label = if (labeled) text(13f, 2, bold = true).apply {
      importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
      minLines = 2
      key.addView(this, LayoutParams(dp(if (short) 76 else 110), LayoutParams.WRAP_CONTENT))
    } else null
    row.addView(key, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
      marginStart = dp(2)
      marginEnd = dp(2)
    })
    keys[action] = Key(key, button, label)
  }

  fun bind(snapshot: VoiceOverlaySnapshot) {
    val dark = when (snapshot.text("appearance")) {
      "dark" -> true
      "light" -> false
      else -> resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    }
    val direction = when (snapshot.text("direction")) {
      "rtl" -> LAYOUT_DIRECTION_RTL
      "ltr" -> LAYOUT_DIRECTION_LTR
      else -> resources.configuration.layoutDirection
    }
    if (layoutDirection != direction) layoutDirection = direction
    val themeChanged = dark != darkMode
    if (themeChanged) {
      darkMode = dark
      palette = palette(dark)
      background = shape(palette.surface, if (bar) 32 else 26)
      status.setTextColor(palette.text)
      target.setTextColor(palette.text)
      target.background = RippleDrawable(ColorStateList.valueOf(0x33808080), shape(palette.soft, 16), null)
      caption.setTextColor(palette.muted)
      clock.setTextColor(palette.muted)
    }

    val state = snapshot.text("status").ifBlank { snapshot.text("panelTitle") }
    val mic = snapshot.text("microphoneLabel").takeUnless { it.isBlank() || it == state }
    val compactStatus = if (bar && snapshot.text("microphone") == "muted") mic ?: state else state
    if (status.text != compactStatus) status.text = compactStatus
    val spoken = listOfNotNull(state, mic).joinToString(" · ")
    val handleLabel = if (bar) {
      "${resources.getString(R.string.t3_overlay_expand)} · $spoken"
    } else {
      resources.getString(R.string.t3_overlay_move)
    }
    if (handle.contentDescription != handleLabel) handle.contentDescription = handleLabel

    val isLive = snapshot.isLive
    val primaryDirection = if (isLive) LAYOUT_DIRECTION_RTL else direction
    if (primary.layoutDirection != primaryDirection) primary.layoutDirection = primaryDirection
    val muted = snapshot.text("microphone") == "muted"
    val active = snapshot.text("microphone") == "active"
    val indicator = when {
      muted -> "muted"
      active || snapshot.controls.any { it.action == "pause" && it.enabled && it.intent == "pause" } -> "wave"
      else -> null
    }
    val waveStyle = indicator to if (active && isLive) palette.active else palette.read
    if (wave.tag != waveStyle) {
      wave.tag = waveStyle
      wave.setImageDrawable(indicator?.let { VoiceOverlayIcon(it, waveStyle.second, dp(17)) })
      wave.visibility = if (indicator == null) GONE else VISIBLE
    }

    bindClock(snapshot.time(if (isLive) "liveStartedAtMs" else "recordingStartedAtMs"))
    if (!bar) {
      val title = listOf(snapshot.text("serverTitle"), snapshot.text("title"))
        .filter(String::isNotBlank).joinToString(" · ").ifBlank { snapshot.text("openLabel") }
      if (target.text != title) target.text = title
      val targetLabel = listOf(snapshot.text("openLabel"), title).distinct().joinToString(" · ")
      if (target.contentDescription != targetLabel) target.contentDescription = targetLabel
      if (themeChanged) {
        target.setCompoundDrawablesRelativeWithIntrinsicBounds(
          VoiceOverlayIcon("chat", palette.text, dp(18)), null, null, null
        )
        target.compoundDrawablePadding = dp(5)
      }
      val excerpt = snapshot.text("caption")
      if (caption.text != excerpt) caption.text = excerpt
      caption.visibility = if (excerpt.isBlank()) INVISIBLE else VISIBLE
    }

    val byAction = snapshot.controls.associateBy { it.action }
    val recordingControls = snapshot.isRecording || byAction.containsKey("cancelRecording") ||
      byAction["record"]?.intent in setOf("sendingRecording", "openingMicrophone")
    media.visibility = if (!isLive && !recordingControls) VISIBLE else GONE
    for ((action, key) in keys) {
      val control = when (action) {
        "collapse" -> VoiceOverlaySnapshot.Control(action, action, snapshot.text("collapseLabel"), true)
        "end" -> if (!isLive) {
          VoiceOverlaySnapshot.Control(action, action, snapshot.text("endLabel"), true)
        } else null
        "pause" -> byAction[action]?.takeIf { !bar || !recordingControls && it.enabled }
        else -> byAction[action]
      }
      val shown = control != null && (!bar || action != "end" || !byAction.containsKey("record"))
      key.container.visibility = when {
        shown -> VISIBLE
        action == "end" && !bar -> INVISIBLE
        else -> GONE
      }
      if (control != null && shown) bindKey(key, control)
    }
  }

  private fun bindKey(key: Key, control: VoiceOverlaySnapshot.Control) {
    val intent = control.intent
    val icon = when (intent) {
      "mute" -> "mic"
      "unmute" -> "muted"
      "liveStart", "record" -> "mic"
      "liveEnd" -> "phone"
      "cancelLive", "cancelRecording", "end" -> "close"
      "sendRecording" -> "send"
      "sendingRecording", "openingMicrophone" -> "busy"
      "resumeReading" -> "play"
      "stopPlayback" -> "stop"
      else -> intent
    }
    val colors = when {
      !control.enabled -> palette.soft to palette.muted
      intent in setOf("liveEnd", "record", "cancelLive") -> 0xffad2037.toInt() to Color.WHITE
      intent in setOf("mute", "liveStart", "sendRecording") -> palette.activeBg to palette.active
      intent in setOf("pause", "resumeReading") -> palette.readBg to palette.read
      else -> palette.soft to palette.text
    }
    if (key.colors != colors || key.symbol != icon) {
      key.colors = colors
      key.symbol = icon
      key.icon.background = RippleDrawable(ColorStateList.valueOf(0x33808080), shape(colors.first, 60), null)
      val drawable = VoiceOverlayIcon(icon, colors.second, dp(if (bar || key.label == null || short) 23 else 36))
      key.icon.setImageDrawable(drawable)
    }
    key.label?.let { label ->
      if (label.currentTextColor != palette.text) label.setTextColor(palette.text)
    }
    if (key.control == control) return
    key.control = control
    key.icon.contentDescription = control.label
    key.icon.isEnabled = control.enabled
    key.label?.text = control.label
  }

  private fun bindClock(start: Long?) {
    if (clockStart == start) return
    clockStart = start
    if (start == null) {
      clock.stop()
      clock.visibility = GONE
    } else {
      clock.base = start
      clock.visibility = VISIBLE
      if (isAttachedToWindow) clock.start()
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    if (clockStart != null) clock.start()
  }

  override fun onDetachedFromWindow() {
    clock.stop()
    super.onDetachedFromWindow()
  }
}
