package expo.modules.t3voiceoverlay

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.view.View
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin

internal class VoiceOverlayWaveformView(context: Context) : View(context) {
  enum class Mode { DOTS, LIVE, STATIC, PROGRESS, NONE }

  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
  private val rect = RectF()
  private var mode = Mode.DOTS
  private var activeColor = 0xff6a6484.toInt()
  private var trackColor = 0xffdcd8e8.toInt()
  private var liveLevels = FloatArray(BAR_COUNT)
  private var staticProgress = 1f
  private var segmentIndex = 0
  private var segmentCount = 0
  private var segmentFilled = true
  private var staticBars = DEFAULT_SHAPE

  private fun dp(value: Float) = value * resources.displayMetrics.density

  fun configure(
    mode: Mode,
    activeColor: Int,
    trackColor: Int,
    segmentIndex: Int = 0,
    segmentCount: Int = 0,
    segmentFilled: Boolean = true,
    staticProgress: Float = 1f,
  ) {
    val changed = this.mode != mode ||
      this.activeColor != activeColor ||
      this.trackColor != trackColor ||
      this.segmentIndex != segmentIndex ||
      this.segmentCount != segmentCount ||
      this.segmentFilled != segmentFilled ||
      this.staticProgress != staticProgress
    this.mode = mode
    this.activeColor = activeColor
    this.trackColor = trackColor
    this.segmentIndex = segmentIndex
    this.segmentCount = segmentCount
    this.segmentFilled = segmentFilled
    this.staticProgress = staticProgress
    if (changed) invalidate()
  }

  fun setLiveLevels(levels: FloatArray) {
    if (levels.isEmpty()) {
      liveLevels.fill(0f)
    } else {
      val start = (levels.size - BAR_COUNT).coerceAtLeast(0)
      val offset = (BAR_COUNT - (levels.size - start)).coerceAtLeast(0)
      for (i in 0 until offset) liveLevels[i] = 0f
      for (i in offset until BAR_COUNT) {
        liveLevels[i] = levels[start + (i - offset)].coerceIn(0f, 1f)
      }
      staticBars = liveLevels.copyOf()
    }
    if (mode == Mode.LIVE) invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    val w = width.toFloat()
    val h = height.toFloat()
    if (w <= 0f || h <= 0f || mode == Mode.NONE) return
    val centerY = h / 2f

    when (mode) {
      Mode.NONE -> return
      Mode.DOTS -> {
        val barW = dp(3f)
        val count = ((w / dp(6f)).toInt()).coerceIn(12, BAR_COUNT)
        val step = if (count > 1) (w - barW) / (count - 1) else 0f
        val r = barW / 2f
        paint.color = trackColor
        for (i in 0 until count) {
          val x = i * step
          rect.set(x, centerY - r, x + barW, centerY + r)
          canvas.drawRoundRect(rect, r, r, paint)
        }
      }
      Mode.LIVE, Mode.STATIC -> {
        val barW = dp(3f)
        val count = ((w / dp(6f)).toInt()).coerceIn(16, BAR_COUNT)
        val step = if (count > 1) (w - barW) / (count - 1) else 0f
        val minH = dp(3f)
        val maxH = (h - dp(4f)).coerceAtLeast(minH)
        val r = barW / 2f
        val source = if (mode == Mode.LIVE) liveLevels else staticBars
        for (i in 0 until count) {
          val sampleIndex = ((i.toFloat() / count) * source.size).toInt().coerceIn(0, source.size - 1)
          val level = source[sampleIndex].coerceIn(0f, 1f)
          val barH = minH + level * (maxH - minH)
          val filled = mode == Mode.LIVE || staticProgress >= 1f || (i.toFloat() / count) <= staticProgress
          paint.color = if (filled) activeColor else trackColor
          val x = i * step
          rect.set(x, centerY - barH / 2f, x + barW, centerY + barH / 2f)
          canvas.drawRoundRect(rect, r, r, paint)
        }
      }
      Mode.PROGRESS -> {
        val count = segmentCount.coerceIn(1, 24)
        val gap = dp(4f)
        val barH = dp(6f)
        val r = barH / 2f
        val segW = ((w - gap * (count - 1)) / count).coerceAtLeast(dp(4f))
        for (i in 0 until count) {
          val x = i * (segW + gap)
          paint.color = if (segmentFilled && i <= segmentIndex) activeColor else trackColor
          rect.set(x, centerY - r, x + segW, centerY + r)
          canvas.drawRoundRect(rect, r, r, paint)
        }
      }
    }
  }

  companion object {
    private const val BAR_COUNT = 44
    private val DEFAULT_SHAPE = FloatArray(BAR_COUNT) { i ->
      (0.15f + abs(sin(i * 0.55) * cos(i * 0.21 + 1.0)).toFloat() * 0.78f).coerceIn(0.12f, 1f)
    }
  }
}
