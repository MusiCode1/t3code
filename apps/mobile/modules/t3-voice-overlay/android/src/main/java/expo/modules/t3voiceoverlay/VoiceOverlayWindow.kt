package expo.modules.t3voiceoverlay

import android.content.Context
import android.content.res.Configuration
import android.graphics.PixelFormat
import android.graphics.Rect
import android.os.Build
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowInsets
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import android.widget.FrameLayout
import kotlin.math.roundToInt

internal class VoiceOverlayWindow(
  private val context: Context,
  private val manager: WindowManager,
  private val onAction: (String) -> Unit,
  private val onSubmitText: (String) -> Unit,
  private val onLost: () -> Unit
) {
  private data class Anchor(val right: Boolean, val height: Float)
  private val placement = context.getSharedPreferences("voice_overlay_placement", Context.MODE_PRIVATE)
  private var typingFocused = false
  private var draftText = ""

  private val root = object : FrameLayout(context) {
    override fun onTouchEvent(event: MotionEvent): Boolean {
      if (event.actionMasked == MotionEvent.ACTION_OUTSIDE && typingFocused) {
        clearTypingFocus()
        return true
      }
      return super.onTouchEvent(event)
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
      if (event.keyCode == KeyEvent.KEYCODE_BACK && event.action == KeyEvent.ACTION_UP && typingFocused) {
        clearTypingFocus()
        return true
      }
      return super.dispatchKeyEvent(event)
    }
  }.apply { clipChildren = false }

  private val params = WindowManager.LayoutParams(
    1, 1, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
      WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM or
      WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
    PixelFormat.TRANSLUCENT
  ).apply {
    gravity = Gravity.TOP or Gravity.LEFT
    softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
    if (Build.VERSION.SDK_INT >= 30) {
      setFitInsetsTypes(0)
      layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
    }
  }
  private var attached = false
  private var dragging = false
  private var activeHandle: View? = null
  private var expanded = false
  private var bounds = Rect()
  private var data = VoiceOverlaySnapshot(emptyMap())
  private var systemDark =
    context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
  private val panels = mutableMapOf<VoiceOverlayPanel.Form, VoiceOverlayPanel>()
  private var current: VoiceOverlayPanel? = null
  private val recalculate = Runnable {
    try {
      refreshGeometry()
    } catch (_: RuntimeException) {
      onLost()
    }
  }

  init {
    root.setOnApplyWindowInsetsListener { _, insets ->
      scheduleGeometry()
      insets
    }
    root.viewTreeObserver.addOnGlobalLayoutListener { scheduleGeometry() }
  }

  private fun dp(value: Int) = (value * context.resources.displayMetrics.density).roundToInt()
  private val orientation get() = context.resources.configuration.orientation
  private val anchor: Anchor
    get() {
      val rtl = when (data.text("direction")) {
        "rtl" -> true
        "ltr" -> false
        else -> context.resources.configuration.layoutDirection == View.LAYOUT_DIRECTION_RTL
      }
      return Anchor(
        placement.getBoolean("right_$orientation", !rtl),
        placement.getFloat("height_$orientation", 0.75f).coerceIn(0f, 1f)
      )
    }

  private fun saveAnchor(anchor: Anchor) {
    placement.edit()
      .putBoolean("right_$orientation", anchor.right)
      .putFloat("height_$orientation", anchor.height)
      .apply()
  }

  private fun syncKeepScreenOn() {
    val keep = data.bool("phoneShareActive") || AssistantScreen.attached
    val flag = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
    val nextFlags = if (keep) params.flags or flag else params.flags and flag.inv()
    root.keepScreenOn = keep
    if (nextFlags != params.flags) {
      params.flags = nextFlags
      if (attached) runCatching { manager.updateViewLayout(root, params) }
    }
  }

  private fun setTypingFocus(focusable: Boolean) {
    if (typingFocused == focusable) return
    typingFocused = focusable
    val notFocusable = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
    val altIm = WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM
    val notTouchModal = WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
    val watchOutside = WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH
    params.flags = if (focusable) {
      (params.flags and notFocusable.inv() and altIm.inv()) or notTouchModal or watchOutside
    } else {
      (params.flags and notTouchModal.inv() and watchOutside.inv()) or notFocusable or altIm
    }
    if (attached) runCatching { manager.updateViewLayout(root, params) }
  }

  private fun requestTypingFocus(target: View) {
    if (!attached) return
    setTypingFocus(true)
    target.post {
      if (!attached || !typingFocused) return@post
      target.requestFocus()
      val imm = context.getSystemService(InputMethodManager::class.java)
      imm?.showSoftInput(target, InputMethodManager.SHOW_IMPLICIT)
    }
  }

  private fun clearTypingFocus() {
    val wasFocused = typingFocused
    val input = current?.blurInput()
    if (input != null) {
      val imm = context.getSystemService(InputMethodManager::class.java)
      imm?.hideSoftInputFromWindow(input.windowToken, 0)
    }
    if (wasFocused) {
      setTypingFocus(false)
      scheduleGeometry()
    }
  }

  fun attach(snapshot: VoiceOverlaySnapshot) {
    data = snapshot
    syncKeepScreenOn()
    layout()
    manager.addView(root, params)
    attached = true
    AssistantScreen.attach(root) {
      syncKeepScreenOn()
      current?.bind(data, systemDark)
    }
    root.requestApplyInsets()
  }

  fun setVisible(visible: Boolean) {
    val visibility = if (visible) View.VISIBLE else View.INVISIBLE
    if (!visible) clearTypingFocus()
    if (root.visibility == visibility) return
    root.visibility = visibility
    val notTouchable = WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
    params.flags = if (visible) params.flags and notTouchable.inv() else params.flags or notTouchable
    if (attached) manager.updateViewLayout(root, params)
  }

  fun update(snapshot: VoiceOverlaySnapshot) {
    data = snapshot
    syncKeepScreenOn()
    layout()
  }

  fun updateAudioLevels(levels: FloatArray) {
    current?.updateAudioLevels(levels)
  }

  fun setExpanded(value: Boolean, focusInput: Boolean = false): Boolean {
    if (!value) clearTypingFocus()
    expanded = value
    cancelGesture()
    layout()
    val isExpanded = current != null && current != panels[VoiceOverlayPanel.Form.BAR]
    if (isExpanded && focusInput) current?.focusTextInput()
    return isExpanded
  }

  fun configurationChanged(newConfig: Configuration? = null) {
    val cfg = newConfig ?: context.resources.configuration
    systemDark = cfg.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    clearTypingFocus()
    cancelGesture()
    removePanels()
    layout()
  }

  private fun cancelGesture() {
    activeHandle?.isPressed = false
    activeHandle = null
    dragging = false
  }

  fun refreshGeometry() {
    if (attached && visibleBounds() != bounds) {
      cancelGesture()
      layout()
    }
  }

  private fun scheduleGeometry() {
    root.removeCallbacks(recalculate)
    root.post(recalculate)
  }

  private fun layout() {
    if (dragging) {
      current?.bind(data, systemDark)
      return
    }
    bounds = visibleBounds()
    val compactWidth = minOf(dp(258), bounds.width())
    // Avoid inflating every control before the microphone opens on a cold launch.
    if (data.kind == "opening" && current == null) {
      if (root.childCount == 0) {
        root.addView(android.widget.TextView(context).apply {
          text = data.text("status")
          gravity = Gravity.CENTER
          setTextColor(android.graphics.Color.WHITE)
          setBackgroundColor(0xe6202020.toInt())
          setOnClickListener { onAction("end") }
        }, FrameLayout.LayoutParams(-1, -1))
      }
      params.width = compactWidth.coerceAtLeast(1)
      params.height = dp(52)
      position(anchor)
      return
    }
    val panelWidth = minOf(dp(320), bounds.width())
    var selected: VoiceOverlayPanel? = null
    if (expanded && panelWidth >= dp(252)) {
      if (panelWidth >= dp(264)) {
        selected = fittingPanel(VoiceOverlayPanel.Form.FULL, panelWidth)
      }
      if (selected == null) selected = fittingPanel(VoiceOverlayPanel.Form.SHORT, panelWidth)
      // Never collapse to the compact bar while the user is actively typing in an open IME.
      if (selected == null && typingFocused) {
        selected = panel(VoiceOverlayPanel.Form.SHORT).also { measure(it, panelWidth) }
      }
    }
    val panel = selected ?: panel(VoiceOverlayPanel.Form.BAR)
    val width = if (selected == null) compactWidth else panelWidth
    if (selected == null) {
      if (typingFocused) clearTypingFocus()
      measure(panel, width)
    }
    val old = current
    if (old !== panel) {
      cancelGesture()
      val hadFocus = old?.toggle?.isFocused == true
      root.removeAllViews()
      root.addView(panel, FrameLayout.LayoutParams(-1, -2))
      current = panel
      panel.setDraftText(draftText)
      if (hadFocus) panel.toggle.requestFocus()
    }
    params.width = width.coerceAtLeast(1)
    params.height = minOf(panel.measuredHeight, maxOf(1, bounds.height())).coerceAtLeast(1)
    position(anchor)
  }

  private fun fittingPanel(form: VoiceOverlayPanel.Form, width: Int): VoiceOverlayPanel? {
    val panel = panel(form)
    measure(panel, width)
    return panel.takeIf { it.measuredHeight <= bounds.height() }
  }

  private fun measure(panel: VoiceOverlayPanel, width: Int) {
    panel.measure(
      View.MeasureSpec.makeMeasureSpec(width.coerceAtLeast(1), View.MeasureSpec.EXACTLY),
      View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
    )
  }

  private fun panel(form: VoiceOverlayPanel.Form): VoiceOverlayPanel {
    val panel = panels.getOrPut(form) {
      VoiceOverlayPanel(
        context = context,
        form = form,
        onAction = onAction,
        onSubmitText = { text ->
          draftText = ""
          panels.values.forEach { it.setDraftText("") }
          clearTypingFocus()
          onSubmitText(text)
        },
        onDraftChanged = { text -> draftText = text },
        onRequestTypingFocus = ::requestTypingFocus,
        onClearTypingFocus = ::clearTypingFocus,
        onRequestLayout = { layout() },
      ).also { wireMovement(it.handle) }
    }
    panel.setDraftText(draftText)
    panel.bind(data, systemDark)
    return panel
  }

  private fun position(anchor: Anchor) {
    val right = maxOf(bounds.left, bounds.right - params.width)
    val vertical = maxOf(0, bounds.height() - params.height)
    move(if (anchor.right) right else bounds.left, bounds.top + (vertical * anchor.height).roundToInt())
  }

  private fun move(x: Int, y: Int) {
    val left = x.coerceIn(bounds.left, maxOf(bounds.left, bounds.right - params.width))
    val top = y.coerceIn(bounds.top, maxOf(bounds.top, bounds.bottom - params.height))
    params.x = left
    params.y = top
    if (attached && (left != lastX || top != lastY || params.width != lastWidth || params.height != lastHeight)) {
      manager.updateViewLayout(root, params)
    }
    lastX = left
    lastY = top
    lastWidth = params.width
    lastHeight = params.height
  }

  private var lastX = 0
  private var lastY = 0
  private var lastWidth = 0
  private var lastHeight = 0

  private fun wireMovement(handle: View) {
    val slop = ViewConfiguration.get(context).scaledTouchSlop
    var downX = 0f
    var downY = 0f
    var originX = 0
    var originY = 0
    handle.setOnTouchListener { _, event ->
      try {
        when (event.actionMasked) {
          MotionEvent.ACTION_DOWN -> {
            downX = event.rawX
            downY = event.rawY
            originX = params.x
            originY = params.y
            activeHandle = handle
            handle.isPressed = handle.isClickable
          }
          MotionEvent.ACTION_MOVE -> if (activeHandle === handle) {
            val dx = event.rawX - downX
            val dy = event.rawY - downY
            if (dx * dx + dy * dy > slop * slop) {
              dragging = true
              handle.isPressed = false
            }
            if (dragging) move(originX + dx.roundToInt(), originY + dy.roundToInt())
          }
          MotionEvent.ACTION_POINTER_DOWN, MotionEvent.ACTION_CANCEL -> {
            val needsSnap = dragging
            cancelGesture()
            if (needsSnap) layout()
          }
          MotionEvent.ACTION_UP -> if (activeHandle === handle) {
            activeHandle = null
            handle.isPressed = false
            if (dragging) {
              val range = bounds.height() - params.height
              val fraction = if (range > 0) (params.y - bounds.top).toFloat() / range else anchor.height
              val right = params.x + params.width / 2 >= bounds.centerX()
              saveAnchor(Anchor(right, fraction.coerceIn(0f, 1f)))
              dragging = false
              layout()
            } else if (handle.isClickable) {
              val dx = event.rawX - downX
              val dy = event.rawY - downY
              if (dx * dx + dy * dy <= slop * slop) handle.performClick()
            }
          }
        }
      } catch (_: RuntimeException) {
        onLost()
      }
      true
    }
    handle.accessibilityDelegate = object : View.AccessibilityDelegate() {
      private val actions = listOf(
        R.string.t3_overlay_move_left,
        R.string.t3_overlay_move_right,
        R.string.t3_overlay_move_up,
        R.string.t3_overlay_move_down
      )

      override fun onInitializeAccessibilityNodeInfo(host: View, info: android.view.accessibility.AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(host, info)
        for (id in actions) {
          info.addAction(android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction(id, context.getString(id)))
        }
      }

      override fun performAccessibilityAction(host: View, action: Int, args: android.os.Bundle?): Boolean {
        if (action !in actions) return super.performAccessibilityAction(host, action, args)
        val current = anchor
        val next = when (action) {
          R.string.t3_overlay_move_left -> current.copy(right = false)
          R.string.t3_overlay_move_right -> current.copy(right = true)
          R.string.t3_overlay_move_up -> current.copy(height = (current.height - 0.15f).coerceAtLeast(0f))
          else -> current.copy(height = (current.height + 0.15f).coerceAtMost(1f))
        }
        saveAnchor(next)
        try {
          position(next)
        } catch (_: RuntimeException) {
          onLost()
        }
        return true
      }
    }
  }

  @Suppress("DEPRECATION")
  private fun visibleBounds(): Rect {
    val area = if (Build.VERSION.SDK_INT >= 30) {
      val metrics = manager.currentWindowMetrics
      val stable = metrics.windowInsets.getInsetsIgnoringVisibility(
        WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout()
      )
      // View insets can be zero when the narrow overlay does not intersect the IME.
      val displayIme = metrics.windowInsets.getInsets(WindowInsets.Type.ime())
      val viewIme = root.rootWindowInsets?.getInsets(WindowInsets.Type.ime())
      Rect(
        maxOf(stable.left, displayIme.left), maxOf(stable.top, displayIme.top),
        metrics.bounds.width() - maxOf(stable.right, displayIme.right),
        metrics.bounds.height() - maxOf(stable.bottom, displayIme.bottom, viewIme?.bottom ?: 0)
      )
    } else {
      val display = android.graphics.Point()
      manager.defaultDisplay.getRealSize(display)
      Rect(0, dp(24), display.x, display.y - dp(24))
    }
    if (attached && Build.VERSION.SDK_INT < 30) {
      val frame = Rect()
      root.getWindowVisibleDisplayFrame(frame)
      if (!frame.isEmpty) area.intersect(frame)
    }
    val margin = dp(4)
    if (area.width() > margin * 2 && area.height() > margin * 2) area.inset(margin, margin)
    return area
  }

  private fun removePanels() {
    panels.clear()
    root.removeAllViews()
    current = null
  }

  fun dispose() {
    clearTypingFocus()
    AssistantScreen.detach(root)
    root.removeCallbacks(recalculate)
    removePanels()
    if (attached) {
      attached = false
      manager.removeViewImmediate(root)
    }
  }
}
