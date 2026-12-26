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
import android.text.Editable
import android.text.InputType
import android.text.TextUtils
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.Chronometer
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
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
  val mode: String = text("mode").ifBlank { "read" }
  val kind: String = text("kind").ifBlank { "ready" }
  val tone: String = text("tone").ifBlank { "idle" }
  val callLayout: Boolean = bool("callLayout")
  val isRecording: Boolean = kind == "recording"
  val workingDots: Boolean = bool("workingDots")
  val phoneShareState: String = text("phoneShareState").ifBlank { "off" }
  val phoneShareActive: Boolean =
    bool("phoneShareActive") || phoneShareState == "active" || phoneShareState == "pickingApp"
}

private class MaxHeightScrollView(
  context: Context,
  private val maxHeightPx: Int,
) : ScrollView(context) {
  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    val limited = MeasureSpec.makeMeasureSpec(maxHeightPx, MeasureSpec.AT_MOST)
    super.onMeasure(widthMeasureSpec, limited)
  }
}

internal class VoiceOverlayPanel(
  context: Context,
  private val form: Form,
  private val onAction: (String) -> Unit,
  private val onSubmitText: (String) -> Unit,
  private val onDraftChanged: (String) -> Unit,
  private val onRequestTypingFocus: (View) -> Unit,
  private val onClearTypingFocus: () -> Unit,
  private val onRequestLayout: () -> Unit,
) : LinearLayout(context) {
  enum class Form { BAR, FULL, SHORT }

  private val bar = form == Form.BAR
  private val short = form == Form.SHORT
  private val handler = Handler(Looper.getMainLooper())

  private var darkMode: Boolean? = null
  private var palette = voiceOverlayPalette(false)
  private var currentTone = "idle"
  private var currentSnapshot = VoiceOverlaySnapshot(emptyMap())
  private var lastPhoneShareActive = false
  private var confirmingDelete = false
  private var quickTypeOpen = false
  private var updatingDraft = false
  private var lastInputLines = 1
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
    setTextSize(TypedValue.COMPLEX_UNIT_SP, if (bar) 15.5f else 20f)
    setTypeface(typeface, Typeface.BOLD)
    textAlignment = TEXT_ALIGNMENT_VIEW_START
    gravity = Gravity.START or Gravity.CENTER_VERTICAL
    if (bar) maxLines = 1 else setSingleLine()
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
    setTextSize(TypedValue.COMPLEX_UNIT_SP, if (bar) 14f else 20f)
    textDirection = TEXT_DIRECTION_LTR
    setSingleLine()
    visibility = GONE
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
  }
  private var clockStart: Long? = null

  // Compact bar phone-share indicator
  private val compactShareDot = View(context).apply {
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
  }
  private val compactShareText = TextView(context).apply {
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
    setTypeface(typeface, Typeface.BOLD)
    textAlignment = TEXT_ALIGNMENT_VIEW_START
    gravity = Gravity.START or Gravity.CENTER_VERTICAL
    setSingleLine()
    ellipsize = TextUtils.TruncateAt.END
  }
  private val compactShareRow = LinearLayout(context).apply {
    orientation = HORIZONTAL
    gravity = Gravity.CENTER_VERTICAL
    visibility = GONE
    addView(compactShareDot, LayoutParams(dp(7), dp(7)).apply { marginEnd = dp(5) })
    addView(compactShareText, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
  }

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
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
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
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
    setTypeface(typeface, Typeface.BOLD)
    setSingleLine()
  }
  private val captionRow = LinearLayout(context).apply {
    orientation = HORIZONTAL
    gravity = Gravity.CENTER_VERTICAL
  }
  private val captionView = TextView(context).apply {
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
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

  // Mode switcher (Write | Read) inside expanded popup
  private val modeSwitcher = LinearLayout(context).apply {
    orientation = HORIZONTAL
    gravity = Gravity.CENTER_VERTICAL
    setPadding(dp(3), dp(3), dp(3), dp(3))
    visibility = GONE
  }
  private val writeModeIcon = ImageView(context).apply {
    scaleType = ImageView.ScaleType.CENTER
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
  }
  private val writeModeLabel = TextView(context).apply {
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
    setTypeface(typeface, Typeface.BOLD)
    setSingleLine()
  }
  private val writeModeTab = LinearLayout(context).apply {
    orientation = HORIZONTAL
    gravity = Gravity.CENTER
    isClickable = true
    isFocusable = true
    addView(writeModeIcon, LayoutParams(dp(16), dp(16)).apply { marginEnd = dp(5) })
    addView(writeModeLabel, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
    setOnClickListener {
      if (currentSnapshot.mode != "write" && currentSnapshot.bool("canWrite")) {
        quickTypeOpen = false
        onAction("modeWrite")
      }
    }
  }
  private val readModeIcon = ImageView(context).apply {
    scaleType = ImageView.ScaleType.CENTER
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
  }
  private val readModeLabel = TextView(context).apply {
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
    setTypeface(typeface, Typeface.BOLD)
    setSingleLine()
  }
  private val readModeTab = LinearLayout(context).apply {
    orientation = HORIZONTAL
    gravity = Gravity.CENTER
    isClickable = true
    isFocusable = true
    addView(readModeIcon, LayoutParams(dp(16), dp(16)).apply { marginEnd = dp(5) })
    addView(readModeLabel, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
    setOnClickListener {
      if (currentSnapshot.mode != "read" && currentSnapshot.bool("canRead")) {
        quickTypeOpen = false
        onClearTypingFocus()
        onAction("modeRead")
      }
    }
  }

  // Unified Phone Access banner/control row
  private val phoneShareRow = LinearLayout(context).apply {
    orientation = HORIZONTAL
    gravity = Gravity.CENTER_VERTICAL
    setPaddingRelative(dp(11), dp(6), dp(8), dp(6))
    minimumHeight = dp(40)
    visibility = GONE
  }
  private val phoneShareDot = View(context).apply {
    visibility = GONE
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
  }
  private val phoneShareIcon = ImageView(context).apply {
    scaleType = ImageView.ScaleType.CENTER
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
  }
  private val phoneShareText = TextView(context).apply {
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
    setTypeface(typeface, Typeface.BOLD)
    textAlignment = TEXT_ALIGNMENT_VIEW_START
    gravity = Gravity.START or Gravity.CENTER_VERTICAL
    maxLines = 2
    ellipsize = TextUtils.TruncateAt.END
  }
  private val phoneShareSecondaryBtn = TextView(context).apply {
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
    setTypeface(typeface, Typeface.BOLD)
    gravity = Gravity.CENTER
    setSingleLine()
    setPadding(dp(10), dp(5), dp(10), dp(5))
    visibility = GONE
  }
  private val phoneSharePrimaryBtn = TextView(context).apply {
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
    setTypeface(typeface, Typeface.BOLD)
    gravity = Gravity.CENTER
    setSingleLine()
    setPadding(dp(10), dp(5), dp(10), dp(5))
    visibility = GONE
  }

  // Write mode scrollable reply preview
  private val replyPreviewText = TextView(context).apply {
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
    textAlignment = TEXT_ALIGNMENT_VIEW_START
    textDirection = TEXT_DIRECTION_ANY_RTL
    gravity = Gravity.START
  }
  private val replyPreviewScroll = MaxHeightScrollView(context, dp(if (short) 62 else 104)).apply {
    visibility = GONE
    setPadding(dp(11), dp(8), dp(11), dp(8))
    isVerticalScrollBarEnabled = true
    addView(replyPreviewText, FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
  }

  // Composer row (used in Write mode and quick-type in Read mode)
  private val composerRow = LinearLayout(context).apply {
    orientation = HORIZONTAL
    gravity = Gravity.CENTER_VERTICAL
    setPaddingRelative(dp(12), dp(4), dp(4), dp(4))
    minimumHeight = dp(44)
    visibility = GONE
  }
  private val inputEditText: EditText = EditText(context).apply {
    background = null
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 14.5f)
    textAlignment = TEXT_ALIGNMENT_VIEW_START
    textDirection = TEXT_DIRECTION_ANY_RTL
    gravity = Gravity.START or Gravity.CENTER_VERTICAL
    maxLines = 3
    setPadding(0, dp(6), dp(6), dp(6))
    inputType = InputType.TYPE_CLASS_TEXT or
      InputType.TYPE_TEXT_FLAG_CAP_SENTENCES or
      InputType.TYPE_TEXT_FLAG_MULTI_LINE
    imeOptions = EditorInfo.IME_ACTION_SEND or EditorInfo.IME_FLAG_NO_EXTRACT_UI
    setOnTouchListener { view, event ->
      if (event.actionMasked == MotionEvent.ACTION_DOWN) {
        onRequestTypingFocus(view)
      }
      false
    }
    setOnEditorActionListener { _, actionId, _ ->
      if (actionId == EditorInfo.IME_ACTION_SEND) {
        submitDraft()
        true
      } else {
        false
      }
    }
    addTextChangedListener(object : TextWatcher {
      override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
      override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
      override fun afterTextChanged(s: Editable?) {
        if (!updatingDraft) onDraftChanged(s?.toString().orEmpty())
        updateSendButtonState()
        val lines = this@apply.lineCount.coerceIn(1, 3)
        if (lines != lastInputLines) {
          lastInputLines = lines
          onRequestLayout()
        }
      }
    })
  }
  private val sendTextButton = ImageButton(context).apply {
    setPadding(0, 0, 0, 0)
    scaleType = ImageView.ScaleType.CENTER
    minimumWidth = 0
    minimumHeight = 0
    stateListAnimator = null
    setOnClickListener { submitDraft() }
  }

  // Track row (waveform / action / delete confirmation)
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
  private val quickTypeButton = ImageButton(context).apply {
    setPadding(0, 0, 0, 0)
    scaleType = ImageView.ScaleType.CENTER
    minimumWidth = 0
    minimumHeight = 0
    stateListAnimator = null
    visibility = GONE
    setOnClickListener {
      quickTypeOpen = !quickTypeOpen
      if (quickTypeOpen) {
        bindQuickTypeButton(currentSnapshot)
        bindComposer(currentSnapshot)
        onRequestLayout()
        onRequestTypingFocus(inputEditText)
      } else {
        onClearTypingFocus()
        bindQuickTypeButton(currentSnapshot)
        bindComposer(currentSnapshot)
        onRequestLayout()
      }
    }
  }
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
      setPaddingRelative(dp(15), dp(6), dp(6), dp(6))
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
          addView(compactShareRow, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply {
            topMargin = dp(2)
          })
        }
        addView(status, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
      }
      toggle = handle
      addView(handle, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
      val sec = circleButton(dp(46)).apply { visibility = GONE }
      compactSecondaryButton = sec
      addView(sec, LayoutParams(dp(46), dp(46)).apply { marginStart = dp(6) })
      val red = circleButton(dp(56))
      compactRedButton = red
      addView(red, LayoutParams(dp(56), dp(56)).apply { marginStart = dp(6) })
    } else {
      orientation = VERTICAL
      setPadding(dp(14), 0, dp(14), dp(if (short) 10 else 14))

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
        minimumHeight = dp(42)
      }
      headerRow.addView(collapseButton, LayoutParams(dp(40), dp(40)))
      val titleBox = LinearLayout(context).apply {
        orientation = VERTICAL
        gravity = Gravity.CENTER_VERTICAL
        setPaddingRelative(dp(4), 0, dp(4), 0)
        addView(titleView, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
        addView(subtitleView, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
      }
      headerRow.addView(titleBox, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
      headerRow.addView(quickTypeButton, LayoutParams(dp(40), dp(40)))
      headerRow.addView(openButton, LayoutParams(dp(40), dp(40)))
      headerRow.addView(closeButton, LayoutParams(dp(40), dp(40)))
      header.addView(headerRow, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))

      handle = header
      toggle = collapseButton
      addView(header, LayoutParams(LayoutParams.MATCH_PARENT, dp(if (short) 48 else 54)))

      // Mode switcher (Write | Read)
      val tabHeight = dp(if (short) 28 else 32)
      modeSwitcher.addView(writeModeTab, LayoutParams(0, tabHeight, 1f))
      modeSwitcher.addView(readModeTab, LayoutParams(0, tabHeight, 1f))
      addView(modeSwitcher, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply {
        bottomMargin = dp(6)
      })

      // Unified Phone Access banner / toggle
      phoneShareRow.addView(phoneShareDot, LayoutParams(dp(8), dp(8)).apply { marginEnd = dp(7) })
      phoneShareRow.addView(phoneShareIcon, LayoutParams(dp(18), dp(18)).apply { marginEnd = dp(7) })
      phoneShareRow.addView(phoneShareText, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
      phoneShareRow.addView(phoneShareSecondaryBtn, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
        marginStart = dp(6)
      })
      phoneShareRow.addView(phoneSharePrimaryBtn, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
        marginStart = dp(6)
      })
      addView(phoneShareRow, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply {
        bottomMargin = dp(6)
      })

      // Row 1: status icon + word + dots + end slot (clock / duration / speed / newThread)
      endPill.addView(endPillIcon, LayoutParams(dp(18), dp(18)).apply { marginEnd = dp(5) })
      endPill.addView(endPillLabel, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
      val row1 = LinearLayout(context).apply {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        addView(statusIcon, LayoutParams(dp(24), dp(24)).apply { marginEnd = dp(8) })
        addView(statusWord, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
        addView(dotsContainer, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
        addView(View(context), LayoutParams(0, 1, 1f))
        addView(clock, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
        addView(durationView, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
        addView(endPill, LayoutParams(LayoutParams.WRAP_CONTENT, dp(30)))
      }
      addView(row1, LayoutParams(LayoutParams.MATCH_PARENT, dp(32)))

      // Row 2: caption + optional badge
      captionRow.addView(captionView, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
      captionRow.addView(badgeView, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
        marginStart = dp(8)
      })
      addView(captionRow, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply {
        topMargin = dp(3)
      })

      // Reply preview box (Write mode)
      addView(replyPreviewScroll, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply {
        topMargin = dp(6)
      })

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

      // Inline text composer row (Write mode & Read quick-type)
      composerRow.addView(inputEditText, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
      composerRow.addView(sendTextButton, LayoutParams(dp(38), dp(38)).apply { marginStart = dp(6) })
      addView(composerRow, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply {
        topMargin = dp(8)
      })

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
        topMargin = dp(if (short) 8 else 10)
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
    background = RippleDrawable(ColorStateList.valueOf(0x28808080), null, roundedRect(Color.WHITE, 20))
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

  fun setDraftText(text: String) {
    if (bar) return
    if (inputEditText.text?.toString() == text) return
    updatingDraft = true
    inputEditText.setText(text)
    inputEditText.setSelection(text.length)
    updatingDraft = false
    updateSendButtonState()
  }

  fun focusTextInput() {
    if (bar) return
    if (currentSnapshot.mode == "read" && !quickTypeOpen) {
      quickTypeOpen = true
      bindQuickTypeButton(currentSnapshot)
      bindComposer(currentSnapshot)
      onRequestLayout()
    }
    if (composerRow.visibility == VISIBLE) {
      onRequestTypingFocus(inputEditText)
    }
  }

  fun blurInput(): View? {
    if (bar) return null
    inputEditText.clearFocus()
    return inputEditText
  }

  private fun submitDraft() {
    val text = inputEditText.text?.toString()?.trim().orEmpty()
    if (text.isEmpty() || !currentSnapshot.bool("canSendText")) {
      if (text.isNotEmpty()) showDisabledReason()
      return
    }
    updatingDraft = true
    inputEditText.setText("")
    updatingDraft = false
    updateSendButtonState()
    if (currentSnapshot.mode == "read" && quickTypeOpen) {
      quickTypeOpen = false
      bindQuickTypeButton(currentSnapshot)
      bindComposer(currentSnapshot)
      onRequestLayout()
    }
    onSubmitText(text)
  }

  private fun updateSendButtonState() {
    if (bar) return
    val hasText = !inputEditText.text?.toString()?.trim().isNullOrEmpty()
    val canSend = hasText && currentSnapshot.bool("canSendText")
    sendTextButton.isEnabled = canSend
    val bg = if (canSend) palette.ink else palette.buttonSoft(currentTone)
    val fg = if (canSend) palette.onInk else palette.disabledIcon(currentTone)
    val key = Triple(bg, fg, canSend)
    if (sendTextButton.tag != key) {
      sendTextButton.tag = key
      val circle = roundedRect(bg, 19)
      sendTextButton.background = if (canSend) {
        RippleDrawable(ColorStateList.valueOf(0x33808080), circle, roundedRect(Color.WHITE, 19))
      } else {
        circle
      }
      sendTextButton.setImageDrawable(VoiceOverlayIcon("send", fg, dp(19)))
    }
  }

  fun updateAudioLevels(levels: FloatArray) {
    if (!bar) waveformView.setLiveLevels(levels)
  }

  fun bind(snapshot: VoiceOverlaySnapshot, systemDark: Boolean? = null) {
    val previousKind = currentSnapshot.kind
    val previousMode = currentSnapshot.mode
    currentSnapshot = snapshot
    if (previousKind != snapshot.kind) {
      confirmingDelete = false
      if (whyMessage.isNotEmpty()) {
        handler.removeCallbacks(clearWhyRunnable)
        whyMessage = ""
      }
    }
    if (previousMode != snapshot.mode) {
      quickTypeOpen = false
      if (snapshot.mode != "write") onClearTypingFocus()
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
    val shareActiveChanged = snapshot.phoneShareActive != lastPhoneShareActive
    if (paletteChanged) {
      darkMode = dark
      palette = voiceOverlayPalette(dark)
    }
    currentTone = tone
    lastPhoneShareActive = snapshot.phoneShareActive

    if (paletteChanged || toneChanged || shareActiveChanged) {
      val bg = palette.panelBackground(tone)
      val strokeColor = if (snapshot.phoneShareActive) palette.listen.solid else palette.borderStroke()
      val strokeDp = if (snapshot.phoneShareActive) 2 else 1
      background = roundedRect(bg, if (bar) 34 else 28, strokeColor, strokeDp)
      statusWord.setTextColor(palette.text)
      clock.setTextColor(palette.text)
      compactShareDot.background = roundedRect(palette.listen.solid, 4)
      compactShareText.setTextColor(palette.listen.solid)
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
        openButton.setImageDrawable(VoiceOverlayIcon("open", palette.muted, dp(20)))
        closeButton.setImageDrawable(VoiceOverlayIcon("close", palette.muted, dp(21)))
        replyPreviewScroll.background = roundedRect(palette.buttonSoft(tone), 14)
        replyPreviewText.setTextColor(palette.text)
        composerRow.background = roundedRect(palette.buttonSoft(tone), 22, palette.borderStroke(), 1)
        inputEditText.setTextColor(palette.text)
        inputEditText.setHintTextColor(palette.muted)
      }
    }

    // Status icon + word + dots + clock
    val toneColors = palette.tone(tone)
    val iconName = snapshot.text("icon").ifBlank { if (snapshot.mode == "write") "keyboard" else "mic" }
    val iconKey = iconName to toneColors.solid
    if (statusIcon.tag != iconKey) {
      statusIcon.tag = iconKey
      statusIcon.setImageDrawable(VoiceOverlayIcon(iconName, toneColors.solid, dp(if (bar) 20 else 23)))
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

    bindQuickTypeButton(snapshot)
    bindModeSwitcher(snapshot)
    bindPhoneShareRow(snapshot)
    bindEndSlot(snapshot)
    bindCaption(snapshot)
    bindReplyPreview(snapshot)
    bindTrack(snapshot)
    bindComposer(snapshot)
    bindTransportRow(snapshot)
  }

  private fun bindCompactBar(snapshot: VoiceOverlaySnapshot) {
    if (snapshot.phoneShareActive) {
      compactShareRow.visibility = VISIBLE
      val label = snapshot.text("phoneShareCompactLabel").ifBlank { snapshot.text("phoneShareLabel") }
      if (compactShareText.text != label) compactShareText.text = label
    } else {
      compactShareRow.visibility = GONE
    }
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

  private fun bindQuickTypeButton(snapshot: VoiceOverlaySnapshot) {
    val showQuickType = snapshot.mode == "read"
    quickTypeButton.visibility = if (showQuickType) VISIBLE else GONE
    if (!showQuickType) return
    quickTypeButton.contentDescription = snapshot.text("quickTypeLabel").ifBlank { snapshot.text("writeModeLabel") }
    val active = quickTypeOpen
    val fg = if (active) palette.text else palette.muted
    val bg = if (active) roundedRect(palette.buttonSoft(currentTone), 20) else null
    quickTypeButton.background = RippleDrawable(ColorStateList.valueOf(0x28808080), bg, roundedRect(Color.WHITE, 20))
    quickTypeButton.setImageDrawable(VoiceOverlayIcon("keyboard", fg, dp(20)))
  }

  private fun bindModeSwitcher(snapshot: VoiceOverlaySnapshot) {
    val show = snapshot.mode != "live" && (snapshot.bool("canRead") || snapshot.mode == "read")
    modeSwitcher.visibility = if (show) VISIBLE else GONE
    if (!show) return
    modeSwitcher.background = roundedRect(palette.buttonSoft(currentTone), 18)
    val isWrite = snapshot.mode == "write"
    val writeEnabled = snapshot.bool("canWrite") || isWrite
    val readEnabled = snapshot.bool("canRead") || !isWrite

    writeModeLabel.text = snapshot.text("writeModeLabel").ifBlank { "Write" }
    readModeLabel.text = snapshot.text("readModeLabel").ifBlank { "Read aloud" }

    val selectedBg = roundedRect(palette.surface, 15)
    writeModeTab.background = if (isWrite) selectedBg else null
    writeModeTab.alpha = if (writeEnabled) 1f else 0.4f
    writeModeTab.isEnabled = writeEnabled
    val writeFg = if (isWrite) palette.text else palette.muted
    writeModeLabel.setTextColor(writeFg)
    writeModeIcon.setImageDrawable(VoiceOverlayIcon("keyboard", writeFg, dp(16)))

    readModeTab.background = if (!isWrite) roundedRect(palette.surface, 15) else null
    readModeTab.alpha = if (readEnabled) 1f else 0.4f
    readModeTab.isEnabled = readEnabled
    val readFg = if (!isWrite) palette.text else palette.muted
    readModeLabel.setTextColor(readFg)
    readModeIcon.setImageDrawable(VoiceOverlayIcon("volume", readFg, dp(16)))
  }

  private fun bindPhoneShareRow(snapshot: VoiceOverlaySnapshot) {
    val state = snapshot.phoneShareState
    val show = snapshot.bool("phoneControlAvailable") || state != "off"
    phoneShareRow.visibility = if (show) VISIBLE else GONE
    if (!show) return

    val label = snapshot.text("phoneShareLabel")
    if (phoneShareText.text != label) phoneShareText.text = label

    when (state) {
      "active" -> {
        phoneShareRow.isClickable = false
        phoneShareRow.isLongClickable = false
        phoneShareRow.setOnClickListener(null)
        phoneShareRow.setOnLongClickListener(null)
        phoneShareRow.background = roundedRect(palette.listen.bg, 14, palette.listen.solid, 1)
        phoneShareDot.visibility = VISIBLE
        phoneShareDot.background = roundedRect(palette.listen.solid, 4)
        phoneShareIcon.setImageDrawable(VoiceOverlayIcon("screenShare", palette.listen.solid, dp(18)))
        phoneShareText.setTextColor(palette.text)
        phoneShareSecondaryBtn.visibility = GONE
        phoneSharePrimaryBtn.visibility = VISIBLE
        phoneSharePrimaryBtn.text = snapshot.text("phoneShareStopLabel").ifBlank { "Stop" }
        phoneSharePrimaryBtn.setTextColor(Color.WHITE)
        phoneSharePrimaryBtn.background = RippleDrawable(
          ColorStateList.valueOf(0x33ffffff),
          roundedRect(palette.stop, 12),
          null,
        )
        phoneSharePrimaryBtn.setOnClickListener { onAction("phoneShareStop") }
      }
      "pickingApp" -> {
        phoneShareRow.isClickable = false
        phoneShareRow.isLongClickable = false
        phoneShareRow.setOnClickListener(null)
        phoneShareRow.setOnLongClickListener(null)
        phoneShareRow.background = roundedRect(palette.listen.bg, 14, palette.listen.solid, 1)
        phoneShareDot.visibility = VISIBLE
        phoneShareDot.background = roundedRect(palette.listen.solid, 4)
        phoneShareIcon.setImageDrawable(VoiceOverlayIcon("screenShare", palette.listen.solid, dp(18)))
        phoneShareText.setTextColor(palette.text)
        phoneShareSecondaryBtn.visibility = VISIBLE
        phoneShareSecondaryBtn.text = snapshot.text("phoneSharePickLabel").ifBlank { "Share this app" }
        phoneShareSecondaryBtn.setTextColor(palette.onSolid)
        phoneShareSecondaryBtn.background = RippleDrawable(
          ColorStateList.valueOf(0x33ffffff),
          roundedRect(palette.listen.solid, 12),
          null,
        )
        phoneShareSecondaryBtn.setOnClickListener { onAction("phoneSharePickApp") }
        phoneSharePrimaryBtn.visibility = VISIBLE
        phoneSharePrimaryBtn.text = snapshot.text("phoneShareStopLabel").ifBlank { "Stop" }
        phoneSharePrimaryBtn.setTextColor(Color.WHITE)
        phoneSharePrimaryBtn.background = RippleDrawable(
          ColorStateList.valueOf(0x33ffffff),
          roundedRect(palette.stop, 12),
          null,
        )
        phoneSharePrimaryBtn.setOnClickListener { onAction("phoneShareStop") }
      }
      "needsAccessibility" -> {
        phoneShareRow.isClickable = false
        phoneShareRow.isLongClickable = false
        phoneShareRow.setOnClickListener(null)
        phoneShareRow.setOnLongClickListener(null)
        phoneShareRow.background = roundedRect(palette.need.bg, 14, palette.need.solid, 1)
        phoneShareDot.visibility = GONE
        phoneShareIcon.setImageDrawable(VoiceOverlayIcon("alert", palette.need.solid, dp(18)))
        phoneShareText.setTextColor(palette.text)
        phoneShareSecondaryBtn.visibility = VISIBLE
        phoneShareSecondaryBtn.text = snapshot.text("phoneShareSettingsLabel").ifBlank { "Settings" }
        phoneShareSecondaryBtn.setTextColor(palette.onSolid)
        phoneShareSecondaryBtn.background = RippleDrawable(
          ColorStateList.valueOf(0x33ffffff),
          roundedRect(palette.need.solid, 12),
          null,
        )
        phoneShareSecondaryBtn.setOnClickListener { onAction("phoneShareSettings") }
        phoneSharePrimaryBtn.visibility = VISIBLE
        phoneSharePrimaryBtn.text = "×"
        phoneSharePrimaryBtn.setTextColor(palette.text)
        phoneSharePrimaryBtn.background = RippleDrawable(
          ColorStateList.valueOf(0x28808080),
          roundedRect(palette.buttonSoft(currentTone), 12),
          null,
        )
        phoneSharePrimaryBtn.setOnClickListener { onAction("phoneShareStop") }
      }
      else -> {
        phoneShareDot.visibility = GONE
        phoneShareIcon.setImageDrawable(VoiceOverlayIcon("screenShare", palette.muted, dp(18)))
        phoneShareText.setTextColor(palette.text)
        phoneShareSecondaryBtn.visibility = GONE
        phoneSharePrimaryBtn.visibility = GONE
        phoneShareRow.background = RippleDrawable(
          ColorStateList.valueOf(0x28808080),
          roundedRect(palette.buttonSoft(currentTone), 14),
          null,
        )
        phoneShareRow.isClickable = true
        phoneShareRow.isLongClickable = true
        phoneShareRow.setOnClickListener { onAction("phoneShareStart") }
        phoneShareRow.setOnLongClickListener {
          onAction("phoneShareStartSingle")
          true
        }
      }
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
    val hideForWritePreview =
      snapshot.mode == "write" &&
        !showingWhy &&
        !removable &&
        snapshot.kind == "ready" &&
        snapshot.text("replyPreview").isNotBlank() &&
        snapshot.text("badgeLabel").isBlank()
    captionRow.visibility = if (hideForWritePreview || (caption.isBlank() && snapshot.text("badgeLabel").isBlank())) GONE else VISIBLE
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

  private fun bindReplyPreview(snapshot: VoiceOverlaySnapshot) {
    val reply = snapshot.text("replyPreview")
    val show = snapshot.mode == "write" &&
      reply.isNotBlank() &&
      snapshot.kind != "needsYou" &&
      snapshot.kind != "agentFailed"
    replyPreviewScroll.visibility = if (show) VISIBLE else GONE
    if (show && replyPreviewText.text != reply) {
      replyPreviewText.text = reply
      replyPreviewScroll.scrollTo(0, 0)
    }
  }

  private fun bindTrack(snapshot: VoiceOverlaySnapshot) {
    val kind = snapshot.kind
    val toneColors = palette.tone(currentTone)
    val trackCol = palette.trackColor(currentTone)

    if (snapshot.mode == "write") {
      deletePromptView.visibility = GONE
      deleteConfirmButton.visibility = GONE
      deleteCancelButton.visibility = GONE
      waveformView.visibility = GONE
      val primaryAction = snapshot.text("trackAction")
      val primaryActionLabel = snapshot.text("trackActionLabel")
      val primaryActionIcon = snapshot.text("trackActionIcon")
      if ((kind == "needsYou" || kind == "agentFailed") &&
        primaryAction.isNotBlank() &&
        primaryActionLabel.isNotBlank()
      ) {
        trackRow.visibility = VISIBLE
        showTrackAction(primaryAction, primaryActionLabel, primaryActionIcon, fullWidth = true, useInk = false)
      } else {
        trackActionButton.visibility = GONE
        trackRow.visibility = GONE
      }
      return
    }

    trackRow.visibility = VISIBLE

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

  private fun bindComposer(snapshot: VoiceOverlaySnapshot) {
    val show = snapshot.mode == "write" || (snapshot.mode == "read" && quickTypeOpen)
    composerRow.visibility = if (show) VISIBLE else GONE
    if (!show) return
    val placeholder = snapshot.text("writePlaceholder").ifBlank { "Write a message…" }
    if (inputEditText.hint != placeholder) inputEditText.hint = placeholder
    sendTextButton.contentDescription = snapshot.text("writeSendLabel").ifBlank { "Send" }
    updateSendButtonState()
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
    if (snapshot.mode == "write" || snapshot.slots.isEmpty()) {
      transportRow.visibility = GONE
      return
    }
    transportRow.visibility = VISIBLE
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
    val isWriteExpand = isRed && slot.action == "expandWrite"
    val active = slot.enabled || (isRed && slot.solid)
    val bgColor = when {
      isWriteExpand -> palette.ink
      isRed && slot.callGo && active -> palette.callGo
      isRed && active -> palette.stop
      isRed -> palette.pale
      active -> palette.buttonSoft(currentTone)
      else -> Color.TRANSPARENT
    }
    val fgColor = when {
      isWriteExpand -> palette.onInk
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
