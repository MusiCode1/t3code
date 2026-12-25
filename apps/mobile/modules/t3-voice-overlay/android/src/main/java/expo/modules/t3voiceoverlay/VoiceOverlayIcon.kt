package expo.modules.t3voiceoverlay

import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.drawable.Drawable

internal class VoiceOverlayIcon(
  private val name: String,
  color: Int,
  private val size: Int
) : Drawable() {
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    this.color = color
    strokeWidth = 2f
    strokeCap = Paint.Cap.ROUND
    strokeJoin = Paint.Join.ROUND
  }

  override fun getIntrinsicWidth() = size
  override fun getIntrinsicHeight() = size
  override fun setAlpha(alpha: Int) { paint.alpha = alpha }
  override fun setColorFilter(filter: ColorFilter?) { paint.colorFilter = filter }
  @Deprecated("Deprecated in Android")
  override fun getOpacity() = PixelFormat.TRANSLUCENT

  override fun draw(canvas: Canvas) {
    canvas.save()
    canvas.translate(bounds.left.toFloat(), bounds.top.toFloat())
    canvas.scale(bounds.width() / 24f, bounds.height() / 24f)
    fun line(x1: Float, y1: Float, x2: Float, y2: Float) {
      canvas.drawLine(x1, y1, x2, y2, paint)
    }
    fun path(vararg points: Float, fill: Boolean = false) {
      paint.style = if (fill) Paint.Style.FILL else Paint.Style.STROKE
      val shape = Path().apply {
        moveTo(points[0], points[1])
        for (index in 2 until points.size step 2) lineTo(points[index], points[index + 1])
        if (fill) close()
      }
      canvas.drawPath(shape, paint)
      paint.style = Paint.Style.STROKE
    }
    paint.style = Paint.Style.STROKE
    when (name) {
      "mic", "muted" -> {
        canvas.drawRoundRect(9f, 2f, 15f, 13f, 3f, 3f, paint)
        canvas.drawArc(5f, 3f, 19f, 17f, 0f, 180f, false, paint)
        line(12f, 17f, 12f, 21f)
        line(8f, 21f, 16f, 21f)
        if (name == "muted") line(3f, 3f, 21f, 21f)
      }
      "phone" -> {
        paint.style = Paint.Style.FILL
        val handset = Path().apply {
          moveTo(2f, 12f)
          cubicTo(7f, 6f, 17f, 6f, 22f, 12f)
          quadTo(24f, 14f, 21f, 16f)
          lineTo(19f, 17f)
          lineTo(15f, 13f)
          quadTo(12f, 12f, 9f, 13f)
          lineTo(5f, 17f)
          lineTo(2f, 15f)
          quadTo(0f, 14f, 2f, 12f)
        }
        canvas.drawPath(handset, paint)
      }
      "previous" -> {
        path(17f, 5f, 7f, 12f, 17f, 19f, fill = true)
        line(5f, 5f, 5f, 19f)
      }
      "next" -> {
        path(7f, 5f, 17f, 12f, 7f, 19f, fill = true)
        line(19f, 5f, 19f, 19f)
      }
      "play" -> path(7f, 4f, 20f, 12f, 7f, 20f, fill = true)
      "pause" -> {
        line(8f, 5f, 8f, 19f)
        line(16f, 5f, 16f, 19f)
      }
      "stop" -> {
        paint.style = Paint.Style.FILL
        canvas.drawRoundRect(5f, 5f, 19f, 19f, 2f, 2f, paint)
      }
      "send" -> {
        path(5f, 11f, 12f, 4f, 19f, 11f)
        line(12f, 4f, 12f, 20f)
      }
      "chat" -> path(4f, 5f, 20f, 5f, 20f, 16f, 10f, 16f, 4f, 20f, 4f, 5f)
      "open" -> {
        path(10f, 5f, 5f, 5f, 5f, 19f, 19f, 19f, 19f, 14f)
        path(14f, 5f, 19f, 5f, 19f, 10f)
        line(11f, 13f, 19f, 5f)
      }
      "expand" -> path(6f, 15f, 12f, 9f, 18f, 15f)
      "collapse" -> path(6f, 9f, 12f, 15f, 18f, 9f)
      "close" -> {
        line(6f, 6f, 18f, 18f)
        line(6f, 18f, 18f, 6f)
      }
      "wave" -> {
        line(5f, 10f, 5f, 14f)
        line(10f, 6f, 10f, 18f)
        line(15f, 8f, 15f, 16f)
        line(20f, 10f, 20f, 14f)
      }
      "busy" -> canvas.drawArc(5f, 5f, 19f, 19f, -90f, 270f, false, paint)
    }
    canvas.restore()
  }
}
