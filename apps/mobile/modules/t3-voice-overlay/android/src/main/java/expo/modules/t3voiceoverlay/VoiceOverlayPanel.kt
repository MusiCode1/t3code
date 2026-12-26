package expo.modules.t3voiceoverlay

import android.content.Context
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.LayerDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.widget.Chronometer
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.roundToInt

internal class VoiceOverlaySnapshot(private val data: Map<String, Any?>) {
  data class Slot(
    val slot: String,
    val action: String,
    val icon: String,
    val label: String,
    val enabled: Boolean,
    val solid: Boolean,
    val halo: Boolean,
    val callGo: Boolean,
  )

  fun text(key: String) = data[key] as? String ?: ""
  fun bool(key: String) = data[key] == true
  fun int(key: String, fallback: Int = 0) = (data[key] as? Number)?.toInt() ?: fallback
  fun float(key: String, fallback: Float = 0f) = (data[key] as? Number)?.toFloat() ?: fallback
  fun time(key: String) = (data[key] as? Number)?.toLong()

  private fun parseSlot(raw: Any?): Slot? {
    val fields = raw as? Map<*, *> ?: return null
    val slot = fields["slot"] as? String ?: return null
    val action = fields["action"] as? String ?: return null
    val icon = fields["icon"] as? String ?: return null
    val label = fields["label"] as? String ?: ""
    return Slot(
      slot = slot,
      action = action,
      icon = icon,
      label = label,
      enabled = fields["enabled"] == true,
      solid = fields["solid"] == true,
      halo = fields["halo"] == true,
      callGo = fields["callGo"] == true,
    )
  }

  val slots: List<Slot> = (data["slots"] as? List<*>)?.mapNotNull(::parseSlot).orEmpty()
  val compactSecondary: Slot? = parseSlot(data["compactSecondary"])
  val compactRed: Slot? = parseSlot(data["compactRed"])
  val kind: String = text("kind").ifBlank { "ready" }
  val tone: String = text("tone").ifBlank { "idle" }
  val callLayout: Boolean = bool("callLayout")
  val isRecording: Boolean = kind == "recording"
  val workingDots: Boolean = bool("workingDots")
}

internal class VoiceOverlayPanel(
  context: Context,
  private val form: Form,
  private val onAction: (String) -> Unit,
) : LinearLayout(context) {
  enum class Form { BAR, FULL, SHORT }

  private val bar = form == Form.BAR
  private val short = form == Form.SHORT
  private val handler = Handler(Looper.getMainLooper())

  private var darkMode: Boolean? = null
  private var palette = voiceOverlayPalette(false)
  private var currentTone = "idle"
  private var currentSnapshot = VoiceOverlaySnapshot(emptyMap())
  private var confirmingDelete = false
  private var whyMessage = ""
  private var dotStep = 0
  private var dotsRunning = false

  private val clearWhyRunnable = Runnable {
    whyMessage = ""
    bindCaption(currentSnapshot)
  }
  private val dotTickRunnable = object : Runnable {
    override fun run() {
      if (!dotsRunning || !isAttachedToWindow) return
      dotStep = (dotStep + 1) % 3
      updateDotAlpha()
      handler.postDelayed(this, 500)
    }
  }

  // Shared views
  private val statusIcon = ImageView(context).apply {
    scaleType = ImageView.ScaleType.CENTER
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
  }
  private val statusWord = TextView(context).apply {
    setTextSize(TypedValue.COMPLEX_UNIT_SP, if (bar) 16f else 22f)
    setTypeface(typeface, Typeface.BOLD)
    textAlignment = TEXT_ALIGNMENT_VIEW_START
    gravity = Gravity.START or Gravity.CENTER_VERTICAL
    if (bar) maxLines = 2 else setSingleLine()
    ellipsize = TextUtils.TruncateAt.END
    accessibilityLiveRegion = ACCESSIBILITY_LIVE_REGION_POLITE
  }
  private val dotViews = Array(3) {
    View(context).apply { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO }
  }
  private val dotsContainer = LinearLayout(context).apply {
    orientation = HORIZONTAL
    gravity = Gravity.CENTER_VERTICAL
    visibility = GONE
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    for (i in 0 until 3) {
      addView(dotViews[i], LayoutParams(dp(5), dp(5)).apply {
        marginStart = if (i == 0) dp(4) else dp(3)
      })
    }
  }
  private val clock = Chronometer(context).apply {
    setTextSize(TypedValue.COMPLEX_UNIT_SP, if (bar) 15f else 22f)
    textDirection = TEXT_DIRECTION_LTR
    setSingleLine()
    visibility = GONE
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
  }
  private var clockStart: Long? = null

  // Full / Short header + display views
  private val titleView = TextView(context).apply {
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
    setTypeface(typeface, Typeface.BOLD)
    textAlignment = TEXT_ALIGNMENT_VIEW_START
    gravity = Gravity.START or Gravity.CENTER_VERTICAL
    setSingleLine()
    ellipsize = TextUtils.TruncateAt.END
  }
  private val subtitleView = TextView(context).apply {
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
    textAlignment = TEXT_ALIGNMENT_VIEW_START
    gravity = Gravity.START or Gravity.CENTER_VERTICAL
    setSingleLine()
    ellipsize = TextUtils.TruncateAt.END
  }
  private val durationView = TextView(context).apply {
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 19f)
    textDirection = TEXT_DIRECTION_LTR
    setSingleLine()
    visibility = GONE
  }
  private val endPill = LinearLayout(context).apply {
    orientation = HORIZONTAL
    gravity = Gravity.CENTER
    visibility = GONE
    setPadding(dp(11), 0, dp(11), 0)
  }
  private val endPillIcon = ImageView(context).apply {
    scaleType = ImageView.ScaleType.CENTER
    visibility = GONE
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
  }
  private val endPillLabel = TextView(context).apply {
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
    setTypeface(typeface, Typeface.BOLD)
    setSingleLine()
  }
  private val captionView = TextView(context).apply {
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 14.5f)
    textAlignment = TEXT_ALIGNMENT_VIEW_START
    gravity = Gravity.START or Gravity.CENTER_VERTICAL
    setSingleLine()
    ellipsize = TextUtils.TruncateAt.END
  }
  private val badgeView = TextView(context).apply {
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
    setTypeface(typeface, Typeface.BOLD)
    setSingleLine()
    setPadding(dp(9), dp(2), dp(9), dp(2))
    visibility = GONE
  }
  private val trackRow = LinearLayout(context).apply {
    orientation = HORIZONTAL
    gravity = Gravity.CENTER_VERTICAL
  }
  private val waveformView = VoiceOverlayWaveformView(context)
  private val trackActionButton = LinearLayout(context).apply {
    orientation = HORIZONTAL
    gravity = Gravity.CENTER
    visibility = GONE
    setPadding(dp(15), 0, dp(15), 0)
  }
  private val trackActionIcon = ImageView(context).apply {
    scaleType = ImageView.ScaleType.CENTER
    visibility = GONE
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
  }
  private val trackActionText = TextView(context).apply {
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 14.5f)
    setTypeface(typeface, Typeface.BOLD)
    setSingleLine()
  }
  private val deletePromptView = TextView(context).apply {
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
    setTypeface(typeface, Typeface.BOLD)
    textAlignment = TEXT_ALIGNMENT_VIEW_START
    gravity = Gravity.START or Gravity.CENTER_VERTICAL
    setSingleLine()
    ellipsize = TextUtils.TruncateAt.END
    visibility = GONE
  }
  private val deleteConfirmButton = TextView(context).apply {
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
    setTypeface(typeface, Typeface.BOLD)
    gravity = Gravity.CENTER
    setSingleLine()
    setPadding(dp(13), 0, dp(13), 0)
    visibility = GONE
    setOnClickListener {
      confirmingDelete = false
      onAction("deleteSavedConfirmed")
      bindTrack(currentSnapshot)
    }
  }
  private val deleteCancelButton = TextView(context).apply {
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
    setTypeface(typeface, Typeface.BOLD)
    gravity = Gravity.CENTER
    setSingleLine()
    setPadding(dp(13), 0, dp(13), 0)
    visibility = GONE
    setOnClickListener {
      confirmingDelete = false
      bindTrack(currentSnapshot)
    }
  }

  private val collapseButton = headerIconButton("collapse")
  private val openButton = headerIconButton("open")
  private val closeButton = headerIconButton("end")

  // Transport slots (always LTR!)
  private val transportRow = LinearLayout(context).apply {
    orientation = HORIZONTAL
    layoutDirection = LAYOUT_DIRECTION_LTR
    gravity = Gravity.CENTER_VERTICAL
    clipChildren = false
    clipToPadding = false
  }
  private val slotButtons = mutableMapOf<String, ImageButton>()
  private val slotWrappers = mutableMapOf<String, FrameLayout>()
  private var compactSecondaryButton: ImageButton? = null
  private var compactRedButton: ImageButton? = null

  val handle: LinearLayout
  val toggle: View

  init {
    elevation = dp(10).toFloat()
    clipChildren = false
    clipToPadding = false
    if (bar) {
      orientation = HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPaddingRelative(dp(15), 0, dp(6), 0)
      minimumHeight = dp(68)
      handle = LinearLayout(context).apply {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        isFocusable = true
        isClickable = true
        setOnClickListener { onAction("expand") }
        addView(statusIcon, LayoutParams(dp(20), dp(20)).apply { marginEnd = dp(7) })
        val status = LinearLayout(context).apply {
          orientation = VERTICAL
          addView(statusWord, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
          addView(dotsContainer, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
          addView(clock, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
        }
        addView(status, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
      }
      toggle = handle
      addView(handle, LayoutParams(0, dp(68), 1f))
      val sec = circleButton(dp(46)).apply { visibility = GONE }
      compactSecondaryButton = sec
      addView(sec, LayoutParams(dp(46), dp(46)).apply { marginStart = dp(6) })
      val red = circleButton(dp(56))
      compactRedButton = red
      addView(red, LayoutParams(dp(56), dp(56)).apply { marginStart = dp(6) })
    } else {
      orientation = VERTICAL
      setPadding(dp(14), 0, dp(14), dp(if (short) 10 else 16))

      // Top header with grip bar
      val header = LinearLayout(context).apply {
        orientation = VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
      }
      val grip = View(context).apply {
        alpha = 0.35f
        background = roundedRect(Color.GRAY, 2)
      }
      header.addView(grip, LayoutParams(dp(32), dp(4)).apply { topMargin = dp(7) })

      val headerRow = LinearLayout(context).apply {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        minimumHeight = dp(46)
      }
      headerRow.addView(collapseButton, LayoutParams(dp(44), dp(44)))
      val titleBox = LinearLayout(context).apply {
        orientation = VERTICAL
        gravity = Gravity.CENTER_VERTICAL
        setPaddingRelative(dp(4), 0, dp(4), 0)
        addView(titleView, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
        addView(subtitleView, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
      }
      headerRow.addView(titleBox, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
      headerRow.addView(openButton, LayoutParams(dp(44), dp(44)))
      headerRow.addView(closeButton, LayoutParams(dp(44), dp(44)))
      header.addView(headerRow, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))

      handle = header
      toggle = collapseButton
      addView(header, LayoutParams(LayoutParams.MATCH_PARENT, dp(if (short) 52 else 58)))

      // Row 1: status icon + word + dots + end slot (clock / duration / speed / newThread)
      endPill.addView(endPillIcon, LayoutParams(dp(18), dp(18)).apply { marginEnd = dp(5) })
      endPill.addView(endPillLabel, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
      val row1 = LinearLayout(context).apply {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        addView(statusIcon, LayoutParams(dp(26), dp(26)).apply { marginEnd = dp(9) })
        addView(statusWord, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
        addView(dotsContainer, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
        addView(View(context), LayoutParams(0, 1, 1f))
        addView(clock, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
        addView(durationView, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
        addView(endPill, LayoutParams(LayoutParams.WRAP_CONTENT, dp(32)))
      }
      addView(row1, LayoutParams(LayoutParams.MATCH_PARENT, dp(36)))

      // Row 2: caption + optional badge
      val row2 = LinearLayout(context).apply {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        addView(captionView, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
        addView(badgeView, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
          marginStart = dp(8)
        })
      }
      addView(row2, LayoutParams(LayoutParams.MATCH_PARENT, dp(23)).apply { topMargin = dp(4) })

      // Row 3: track / action / delete confirmation
      trackActionButton.addView(trackActionIcon, LayoutParams(dp(18), dp(18)).apply { marginEnd = dp(6) })
      trackActionButton.addView(trackActionText, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
      trackRow.addView(waveformView, LayoutParams(0, dp(36), 1f))
      trackRow.addView(trackActionButton, LayoutParams(LayoutParams.WRAP_CONTENT, dp(40)))
      trackRow.addView(deletePromptView, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
      trackRow.addView(deleteConfirmButton, LayoutParams(LayoutParams.WRAP_CONTENT, dp(40)).apply {
        marginStart = dp(7)
      })
      trackRow.addView(deleteCancelButton, LayoutParams(LayoutParams.WRAP_CONTENT, dp(40)).apply {
        marginStart = dp(7)
      })
      addView(trackRow, LayoutParams(LayoutParams.MATCH_PARENT, dp(40)).apply { topMargin = dp(4) })

      // Row 4: transport keys (always LTR)
      val normalSize = dp(if (short) 44 else 48)
      val redSize = dp(if (short) 56 else 64)
      for (slotName in listOf("prev", "play", "red", "stop", "next")) {
        val isRed = slotName == "red"
        val size = if (isRed) redSize else normalSize
        val wrapper = FrameLayout(context).apply { clipChildren = false }
        val btn = circleButton(size)
        wrapper.addView(btn, FrameLayout.LayoutParams(size, size, Gravity.CENTER))
        slotButtons[slotName] = btn
        slotWrappers[slotName] = wrapper
        transportRow.addView(wrapper)
      }
      addView(transportRow, LayoutParams(LayoutParams.MATCH_PARENT, redSize).apply {
        topMargin = dp(if (short) 8 else 12)
      })
    }
  }

  private fun dp(value: Int) = (value * resources.displayMetrics.density).roundToInt()

  private fun roundedRect(color: Int, radiusDp: Int, strokeColor: Int = 0, strokeDp: Int = 0) =
    GradientDrawable().apply {
      setColor(color)
      cornerRadius = dp(radiusDp).toFloat()
      if (strokeColor != 0 && strokeDp > 0) setStroke(dp(strokeDp), strokeColor)
    }

  private fun headerIconButton(action: String) = ImageButton(context).apply {
    setPadding(0, 0, 0, 0)
    scaleType = ImageView.ScaleType.CENTER
    minimumWidth = 0
    minimumHeight = 0
    stateListAnimator = null
    background = RippleDrawable(ColorStateList.valueOf(0x28808080), null, roundedRect(Color.WHITE, 22))
    setOnClickListener { onAction(action) }
  }

  private fun circleButton(sizePx: Int) = ImageButton(context).apply {
    setPadding(0, 0, 0, 0)
    scaleType = ImageView.ScaleType.CENTER
    minimumWidth = 0
    minimumHeight = 0
    stateListAnimator = null
    layoutParams = LayoutParams(sizePx, sizePx)
  }

  fun updateAudioLevels(levels: FloatArray) {
    if (!bar) waveformView.setLiveLevels(levels)
  }

  fun bind(snapshot: VoiceOverlaySnapshot, systemDark: Boolean? = null) {
    val previousKind = currentSnapshot.kind
    currentSnapshot = snapshot
    if (previousKind != snapshot.kind) {
      confirmingDelete = false
      if (whyMessage.isNotEmpty()) {
        handler.removeCallbacks(clearWhyRunnable)
        whyMessage = ""
      }
    }

    val dark = when (snapshot.text("appearance")) {
      "dark" -> true
      "light" -> false
      else -> systemDark ?: (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES)
    }
    val direction = when (snapshot.text("direction")) {
      "rtl" -> LAYOUT_DIRECTION_RTL
      "ltr" -> LAYOUT_DIRECTION_LTR
      else -> resources.configuration.layoutDirection
    }
    if (layoutDirection != direction) layoutDirection = direction

    val tone = snapshot.tone
    val paletteChanged = dark != darkMode
    val toneChanged = tone != currentTone
    if (paletteChanged) {
      darkMode = dark
      palette = voiceOverlayPalette(dark)
    }
    currentTone = tone

    if (paletteChanged || toneChanged) {
      val bg = palette.panelBackground(tone)
      background = roundedRect(bg, if (bar) 34 else 30, palette.borderStroke(), 1)
      statusWord.setTextColor(palette.text)
      clock.setTextColor(palette.text)
      titleView.setTextColor(palette.text)
      subtitleView.setTextColor(palette.muted)
      durationView.setTextColor(palette.muted)
      endPillLabel.setTextColor(palette.text)
      deletePromptView.setTextColor(palette.text)
      deleteConfirmButton.setTextColor(Color.WHITE)
      deleteConfirmButton.background = RippleDrawable(
        ColorStateList.valueOf(0x33ffffff),
        roundedRect(palette.stop, 20),
        null,
      )
      deleteCancelButton.setTextColor(palette.text)
      deleteCancelButton.background = RippleDrawable(
        ColorStateList.valueOf(0x28808080),
        roundedRect(palette.buttonSoft(tone), 20),
        null,
      )
      badgeView.setTextColor(palette.text)
      badgeView.background = roundedRect(palette.need.bg, 10)
      if (!bar) {
        collapseButton.setImageDrawable(VoiceOverlayIcon("collapse", palette.muted, dp(22)))
        openButton.setImageDrawable(VoiceOverlayIcon("open", palette.muted, dp(21)))
        closeButton.setImageDrawable(VoiceOverlayIcon("close", palette.muted, dp(22)))
      }
    }

    // Status icon + word + dots + clock
    val toneColors = palette.tone(tone)
    val iconName = snapshot.text("icon").ifBlank { "mic" }
    val iconKey = iconName to toneColors.solid
    if (statusIcon.tag != iconKey) {
      statusIcon.tag = iconKey
      statusIcon.setImageDrawable(VoiceOverlayIcon(iconName, toneColors.solid, dp(if (bar) 20 else 25)))
    }
    val word = snapshot.text("status").ifBlank { snapshot.text("panelTitle") }
    if (statusWord.text != word) statusWord.text = word

    bindWorkingDots(snapshot.workingDots, toneColors.solid)
    bindClock(snapshot.time("clockStartedAtMs"))

    val handleLabel = if (bar) {
      "${resources.getString(R.string.t3_overlay_expand)} · $word"
    } else {
      resources.getString(R.string.t3_overlay_move)
    }
    if (handle.contentDescription != handleLabel) handle.contentDescription = handleLabel

    if (bar) {
      bindCompactBar(snapshot)
      return
    }

    // Header labels & buttons
    val title = snapshot.text("title")
    val subtitle = snapshot.text("projectTitle").ifBlank { snapshot.text("serverTitle") }
    if (titleView.text != title) titleView.text = title
    if (subtitleView.text != subtitle) subtitleView.text = subtitle
    subtitleView.visibility = if (subtitle.isBlank()) GONE else VISIBLE
    collapseButton.contentDescription = snapshot.text("collapseLabel")
    openButton.contentDescription = snapshot.text("openLabel")
    closeButton.contentDescription = snapshot.text("endLabel")

    // End slot in Row 1
    bindEndSlot(snapshot)

    // Row 2: caption + badge
    bindCaption(snapshot)

    // Row 3: waveform / progress / action / delete confirmation
    bindTrack(snapshot)

    // Row 4: transport keys
    bindTransportRow(snapshot)
  }

  private fun bindCompactBar(snapshot: VoiceOverlaySnapshot) {
    val sec = compactSecondaryButton ?: return
    val red = compactRedButton ?: return
    val secondarySlot = snapshot.compactSecondary
    if (secondarySlot != null) {
      sec.visibility = VISIBLE
      bindCircleSlot(sec, secondarySlot, 21, isRed = false)
    } else {
      sec.visibility = GONE
    }
    val redSlot = snapshot.compactRed
    if (redSlot != null) {
      red.visibility = VISIBLE
      bindCircleSlot(red, redSlot, 24, isRed = true)
    } else {
      red.visibility = GONE
    }
  }

  private fun bindEndSlot(snapshot: VoiceOverlaySnapshot) {
    val hasClock = snapshot.time("clockStartedAtMs") != null
    val duration = snapshot.text("durationLabel")
    val speedLabel = snapshot.text("speedLabel")
    val newThreadLabel = snapshot.text("newThreadLabel")

    durationView.visibility = if (!hasClock && duration.isNotBlank()) VISIBLE else GONE
    if (duration.isNotBlank() && durationView.text != duration) durationView.text = duration

    when {
      !hasClock && duration.isBlank() && speedLabel.isNotBlank() -> {
        endPill.visibility = VISIBLE
        endPill.background = RippleDrawable(
          ColorStateList.valueOf(0x28808080),
          roundedRect(palette.buttonSoft(currentTone), 16),
          null,
        )
        endPillIcon.visibility = GONE
        endPillLabel.text = speedLabel
        endPill.contentDescription = snapshot.text("speedAccessibilityLabel").ifBlank { speedLabel }
        endPill.setOnClickListener { onAction("cycleSpeed") }
      }
      !hasClock && duration.isBlank() && newThreadLabel.isNotBlank() -> {
        endPill.visibility = VISIBLE
        endPill.background = RippleDrawable(
          ColorStateList.valueOf(0x28808080),
          roundedRect(palette.buttonSoft(currentTone), 16),
          null,
        )
        endPillIcon.visibility = VISIBLE
        endPillIcon.setImageDrawable(VoiceOverlayIcon("newThread", palette.text, dp(16)))
        endPillLabel.text = newThreadLabel
        endPill.contentDescription = newThreadLabel
        endPill.setOnClickListener { onAction("newThread") }
      }
      else -> {
        endPill.visibility = GONE
      }
    }
  }

  private fun bindCaption(snapshot: VoiceOverlaySnapshot) {
    val showingWhy = whyMessage.isNotBlank()
    val removable = AssistantScreen.attached && !showingWhy
    val caption = when {
      showingWhy -> whyMessage
      removable -> context.getString(R.string.assistant_screen_remove)
      else -> snapshot.text("caption")
    }
    if (removable) captionView.setOnClickListener { AssistantScreen.clear() }
    else captionView.setOnClickListener(null)
    captionView.isClickable = removable
    if (captionView.text != caption) captionView.text = caption
    captionView.setTextColor(if (showingWhy) palette.text else palette.muted)
    captionView.setTypeface(captionView.typeface, if (showingWhy) Typeface.BOLD else Typeface.NORMAL)
    val badge = snapshot.text("badgeLabel")
    if (badge.isNotBlank()) {
      badgeView.text = badge
      badgeView.visibility = VISIBLE
    } else {
      badgeView.visibility = GONE
    }
  }

  private fun bindTrack(snapshot: VoiceOverlaySnapshot) {
    val kind = snapshot.kind
    val toneColors = palette.tone(currentTone)
    val trackCol = palette.trackColor(currentTone)

    if (confirmingDelete && (kind == "saved" || kind == "sendFailed")) {
      waveformView.visibility = GONE
      trackActionButton.visibility = GONE
      deletePromptView.visibility = VISIBLE
      deleteConfirmButton.visibility = VISIBLE
      deleteCancelButton.visibility = VISIBLE
      deletePromptView.text = snapshot.text("deletePromptLabel").ifBlank { "Delete?" }
      deleteConfirmButton.text = snapshot.text("deleteConfirmLabel").ifBlank { "Delete" }
      deleteCancelButton.text = snapshot.text("deleteCancelLabel").ifBlank { "Back" }
      return
    }

    deletePromptView.visibility = GONE
    deleteConfirmButton.visibility = GONE
    deleteCancelButton.visibility = GONE

    val primaryAction = snapshot.text("trackAction")
    val primaryActionLabel = snapshot.text("trackActionLabel")
    val primaryActionIcon = snapshot.text("trackActionIcon")

    when (kind) {
      "needsYou", "agentFailed", "readFailed", "liveFailed" -> {
        waveformView.visibility = GONE
        if (primaryAction.isNotBlank() && primaryActionLabel.isNotBlank()) {
          showTrackAction(primaryAction, primaryActionLabel, primaryActionIcon, fullWidth = true, useInk = false)
        } else {
          trackActionButton.visibility = GONE
        }
      }
      "saved", "sendFailed" -> {
        waveformView.visibility = VISIBLE
        (waveformView.layoutParams as LayoutParams).apply {
          width = 0
          weight = 1f
          marginEnd = dp(10)
        }
        val progress = snapshot.float("savedPlaybackProgress", 1f)
        waveformView.configure(
          mode = VoiceOverlayWaveformView.Mode.STATIC,
          activeColor = toneColors.solid,
          trackColor = trackCol,
          staticProgress = if (snapshot.bool("savedPlaying")) progress else 1f,
        )
        if (primaryAction.isNotBlank() && primaryActionLabel.isNotBlank()) {
          showTrackAction(primaryAction, primaryActionLabel, primaryActionIcon, fullWidth = false, useInk = kind == "saved")
        } else {
          trackActionButton.visibility = GONE
        }
      }
      "recording" -> {
        trackActionButton.visibility = GONE
        waveformView.visibility = VISIBLE
        (waveformView.layoutParams as LayoutParams).apply { width = 0; weight = 1f; marginEnd = 0 }
        waveformView.configure(
          mode = VoiceOverlayWaveformView.Mode.LIVE,
          activeColor = toneColors.solid,
          trackColor = trackCol,
        )
      }
      "transcribing" -> {
        trackActionButton.visibility = GONE
        waveformView.visibility = VISIBLE
        (waveformView.layoutParams as LayoutParams).apply { width = 0; weight = 1f; marginEnd = 0 }
        waveformView.configure(
          mode = VoiceOverlayWaveformView.Mode.STATIC,
          activeColor = toneColors.solid,
          trackColor = trackCol,
          staticProgress = 1f,
        )
      }
      "preparingSpeech", "reading", "paused" -> {
        trackActionButton.visibility = GONE
        waveformView.visibility = VISIBLE
        (waveformView.layoutParams as LayoutParams).apply { width = 0; weight = 1f; marginEnd = 0 }
        waveformView.configure(
          mode = VoiceOverlayWaveformView.Mode.PROGRESS,
          activeColor = toneColors.solid,
          trackColor = trackCol,
          segmentIndex = snapshot.int("segmentIndex", 0),
          segmentCount = snapshot.int("segmentCount", 1),
          segmentFilled = kind != "preparingSpeech",
        )
      }
      "liveReady", "liveConnecting", "liveListening", "liveSpeaking", "liveMuted" -> {
        trackActionButton.visibility = GONE
        waveformView.visibility = INVISIBLE
        waveformView.configure(VoiceOverlayWaveformView.Mode.NONE, toneColors.solid, trackCol)
      }
      else -> {
        trackActionButton.visibility = GONE
        waveformView.visibility = VISIBLE
        (waveformView.layoutParams as LayoutParams).apply { width = 0; weight = 1f; marginEnd = 0 }
        waveformView.configure(VoiceOverlayWaveformView.Mode.DOTS, toneColors.solid, trackCol)
      }
    }
  }

  private fun showTrackAction(
    action: String,
    label: String,
    iconName: String,
    fullWidth: Boolean,
    useInk: Boolean,
  ) {
    val bgColor = if (useInk) palette.ink else palette.tone(currentTone).solid
    val fgColor = if (useInk) palette.onInk else palette.onSolid
    trackActionButton.visibility = VISIBLE
    trackActionButton.layoutParams = LayoutParams(
      if (fullWidth) LayoutParams.MATCH_PARENT else LayoutParams.WRAP_CONTENT,
      dp(40),
    )
    trackActionButton.background = RippleDrawable(
      ColorStateList.valueOf(0x33ffffff),
      roundedRect(bgColor, 20),
      null,
    )
    trackActionText.setTextColor(fgColor)
    trackActionText.text = label
    if (iconName.isNotBlank()) {
      trackActionIcon.visibility = VISIBLE
      trackActionIcon.setImageDrawable(VoiceOverlayIcon(iconName, fgColor, dp(18)))
    } else {
      trackActionIcon.visibility = GONE
    }
    trackActionButton.contentDescription = label
    trackActionButton.setOnClickListener { onAction(action) }
  }

  private fun bindTransportRow(snapshot: VoiceOverlaySnapshot) {
    val slotsById = snapshot.slots.associateBy { it.slot }
    val callLayout = snapshot.callLayout
    transportRow.gravity = if (callLayout) Gravity.CENTER else Gravity.CENTER_VERTICAL
    val ordered = listOf("prev", "play", "red", "stop", "next")
    val normalSize = dp(if (short) 44 else 48)
    val redSize = dp(if (short) 56 else 64)

    for (slotId in ordered) {
      val wrapper = slotWrappers[slotId] ?: continue
      val button = slotButtons[slotId] ?: continue
      val slot = slotsById[slotId]
      val isRed = slotId == "red"
      if (slot == null) {
        wrapper.visibility = GONE
        continue
      }
      wrapper.visibility = VISIBLE
      wrapper.layoutParams = if (callLayout) {
        LayoutParams(if (isRed) redSize else normalSize, redSize).apply {
          marginStart = if (isRed && slotsById.containsKey("play")) dp(26) else 0
        }
      } else if (isRed) {
        LayoutParams(redSize, redSize)
      } else {
        LayoutParams(0, redSize, 1f)
      }
      bindCircleSlot(button, slot, if (isRed) (if (short) 26 else 30) else (if (short) 20 else 23), isRed)
    }
  }

  private fun bindCircleSlot(
    button: ImageButton,
    slot: VoiceOverlaySnapshot.Slot,
    iconDp: Int,
    isRed: Boolean,
  ) {
    val active = slot.enabled || (isRed && slot.solid)
    val bgColor = when {
      isRed && slot.callGo && active -> palette.callGo
      isRed && active -> palette.stop
      isRed -> palette.pale
      active -> palette.buttonSoft(currentTone)
      else -> Color.TRANSPARENT
    }
    val fgColor = when {
      isRed && active -> Color.WHITE
      isRed -> palette.onPale
      active -> palette.text
      else -> palette.disabledIcon(currentTone)
    }

    val visualKey = listOf(slot.icon, bgColor, fgColor, slot.halo, iconDp)
    if (button.tag != visualKey) {
      button.tag = visualKey
      val circle = roundedRect(bgColor, 60)
      val baseDrawable = if (isRed && slot.halo) {
        val halo = GradientDrawable().apply {
          shape = GradientDrawable.OVAL
          setColor(palette.haloColor())
        }
        val inner = GradientDrawable().apply {
          shape = GradientDrawable.OVAL
          setColor(bgColor)
        }
        LayerDrawable(arrayOf(halo, inner)).apply {
          val inset = dp(4)
          setLayerInset(1, inset, inset, inset, inset)
        }
      } else {
        circle
      }
      button.background = if (active) {
        RippleDrawable(ColorStateList.valueOf(0x33808080), baseDrawable, roundedRect(Color.WHITE, 60))
      } else {
        baseDrawable
      }
      button.setImageDrawable(VoiceOverlayIcon(slot.icon, fgColor, dp(iconDp)))
    }

    button.contentDescription = slot.label
    // Keep disabled red button clickable so tapping it explains why recording is blocked.
    button.isEnabled = slot.enabled || isRed
    button.setOnClickListener {
      when {
        slot.action == "deleteSaved" && slot.enabled -> {
          confirmingDelete = true
          bindTrack(currentSnapshot)
        }
        slot.enabled -> onAction(slot.action)
        isRed -> showDisabledReason()
      }
    }
  }

  private fun showDisabledReason() {
    val reason = currentSnapshot.text("disabledReasonLabel")
    if (reason.isBlank()) return
    whyMessage = reason
    bindCaption(currentSnapshot)
    handler.removeCallbacks(clearWhyRunnable)
    handler.postDelayed(clearWhyRunnable, 3500)
  }

  private fun bindWorkingDots(show: Boolean, color: Int) {
    if (!show) {
      dotsRunning = false
      handler.removeCallbacks(dotTickRunnable)
      dotsContainer.visibility = GONE
      return
    }
    dotsContainer.visibility = VISIBLE
    for (dot in dotViews) dot.background = roundedRect(color, 3)
    updateDotAlpha()
    val reducedMotion = runCatching {
      Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
    }.getOrDefault(false)
    if (!reducedMotion && !dotsRunning) {
      dotsRunning = true
      if (isAttachedToWindow) handler.postDelayed(dotTickRunnable, 500)
    }
  }

  private fun updateDotAlpha() {
    for (i in 0 until 3) {
      dotViews[i].alpha = if (i == dotStep) 1f else 0.25f
    }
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
    if (dotsRunning) {
      handler.removeCallbacks(dotTickRunnable)
      handler.postDelayed(dotTickRunnable, 500)
    }
  }

  override fun onDetachedFromWindow() {
    clock.stop()
    handler.removeCallbacks(dotTickRunnable)
    handler.removeCallbacks(clearWhyRunnable)
    super.onDetachedFromWindow()
  }
}
