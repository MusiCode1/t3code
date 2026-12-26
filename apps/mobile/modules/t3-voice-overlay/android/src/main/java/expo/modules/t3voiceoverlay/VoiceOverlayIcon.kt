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
  private val size: Int,
) : Drawable() {
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    this.color = color
    strokeWidth = 2.1f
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
      "mic", "unmute" -> {
        paint.style = Paint.Style.FILL
        canvas.drawRoundRect(9f, 2f, 15f, 13f, 3f, 3f, paint)
        paint.style = Paint.Style.STROKE
        canvas.drawArc(5f, 4f, 19f, 17f, 0f, 180f, false, paint)
        line(12f, 17f, 12f, 21f)
        line(8f, 21f, 16f, 21f)
      }
      "muted", "mute" -> {
        canvas.drawRoundRect(9f, 2f, 15f, 13f, 3f, 3f, paint)
        canvas.drawArc(5f, 4f, 19f, 17f, 0f, 180f, false, paint)
        line(12f, 17f, 12f, 21f)
        line(8f, 21f, 16f, 21f)
        line(3f, 3f, 21f, 21f)
      }
      "record" -> {
        paint.style = Paint.Style.FILL
        canvas.drawCircle(12f, 12f, 7f, paint)
      }
      "deviceMobile" -> {
        paint.style = Paint.Style.STROKE
        canvas.drawRoundRect(5f, 2f, 19f, 22f, 2f, 2f, paint)
        line(11f, 18f, 13f, 18f)
      }
      "phone" -> {
        paint.style = Paint.Style.FILL
        val handset = Path().apply {
          moveTo(6.5f, 4f)
          lineTo(9.5f, 4f)
          lineTo(11f, 8.5f)
          lineTo(8.5f, 10.5f)
          quadTo(10.5f, 14f, 13.5f, 15.5f)
          lineTo(15.5f, 13f)
          lineTo(20f, 14.5f)
          lineTo(20f, 17.5f)
          quadTo(20f, 20f, 17f, 20f)
          quadTo(8f, 19f, 4f, 7f)
          quadTo(4f, 4f, 6.5f, 4f)
          close()
        }
        canvas.drawPath(handset, paint)
      }
      "hangup" -> {
        paint.style = Paint.Style.FILL
        val handset = Path().apply {
          moveTo(2f, 12.5f)
          cubicTo(7f, 6.5f, 17f, 6.5f, 22f, 12.5f)
          quadTo(23.5f, 14.5f, 21f, 16.5f)
          lineTo(19f, 17.2f)
          lineTo(15.5f, 13.5f)
          quadTo(12f, 12.2f, 8.5f, 13.5f)
          lineTo(5f, 17.2f)
          lineTo(2.5f, 16f)
          quadTo(0.5f, 14.5f, 2f, 12.5f)
          close()
        }
        canvas.drawPath(handset, paint)
      }
      "previous" -> {
        path(18f, 5f, 9f, 12f, 18f, 19f, fill = true)
        line(6f, 5f, 6f, 19f)
      }
      "next" -> {
        path(6f, 5f, 15f, 12f, 6f, 19f, fill = true)
        line(18f, 5f, 18f, 19f)
      }
      "play" -> path(7f, 4.5f, 19.5f, 12f, 7f, 19.5f, fill = true)
      "pause" -> {
        paint.style = Paint.Style.FILL
        canvas.drawRoundRect(6f, 5f, 10f, 19f, 1.5f, 1.5f, paint)
        canvas.drawRoundRect(14f, 5f, 18f, 19f, 1.5f, 1.5f, paint)
      }
      "stop" -> {
        paint.style = Paint.Style.FILL
        canvas.drawRoundRect(5.5f, 5.5f, 18.5f, 18.5f, 2.5f, 2.5f, paint)
      }
      "send" -> {
        path(6f, 11f, 12f, 5f, 18f, 11f)
        line(12f, 5f, 12f, 19f)
      }
      "trash" -> {
        line(4f, 7f, 20f, 7f)
        line(9f, 4f, 15f, 4f)
        path(6f, 7f, 7f, 19f, 17f, 19f, 18f, 7f)
        line(10f, 11f, 10f, 15.5f)
        line(14f, 11f, 14f, 15.5f)
      }
      "folder" -> {
        path(4f, 6f, 9f, 6f, 11f, 8.5f, 20f, 8.5f, 20f, 18.5f, 4f, 18.5f, 4f, 6f)
      }
      "saved" -> {
        canvas.drawCircle(12f, 12f, 8.5f, paint)
        path(8.5f, 12.2f, 11f, 14.7f, 15.8f, 9.5f)
      }
      "transcribe" -> {
        path(4f, 8f, 4f, 5f, 7f, 5f)
        path(17f, 5f, 20f, 5f, 20f, 8f)
        path(4f, 16f, 4f, 19f, 7f, 19f)
        path(17f, 19f, 20f, 19f, 20f, 16f)
        line(8.5f, 9.5f, 15.5f, 9.5f)
        line(12f, 9.5f, 12f, 15.5f)
      }
      "thinking" -> {
        canvas.drawArc(7f, 4f, 17f, 14f, 135f, 270f, false, paint)
        line(9.5f, 17f, 14.5f, 17f)
        line(10.5f, 20f, 13.5f, 20f)
        line(12f, 1.5f, 12f, 2.5f)
        line(4f, 9f, 5.2f, 9f)
        line(18.8f, 9f, 20f, 9f)
      }
      "volume" -> {
        path(4f, 9.5f, 8f, 9.5f, 12.5f, 5.5f, 12.5f, 18.5f, 8f, 14.5f, 4f, 14.5f, fill = true)
        canvas.drawArc(13.5f, 8.5f, 17.5f, 15.5f, -55f, 110f, false, paint)
        canvas.drawArc(15.5f, 6f, 21f, 18f, -55f, 110f, false, paint)
      }
      "volumeOff" -> {
        path(4f, 9.5f, 8f, 9.5f, 12.5f, 5.5f, 12.5f, 18.5f, 8f, 14.5f, 4f, 14.5f, fill = true)
        line(16f, 9.5f, 21f, 14.5f)
        line(21f, 9.5f, 16f, 14.5f)
      }
      "hand" -> {
        line(9f, 11f, 9f, 5f)
        line(12f, 11f, 12f, 4f)
        line(15f, 11f, 15f, 5.5f)
        line(18f, 12f, 18f, 8f)
        path(6.5f, 12f, 9f, 14.5f, 9f, 19f, 17.5f, 19f, 18f, 12f)
      }
      "alert" -> {
        path(12f, 4f, 21f, 19f, 3f, 19f, 12f, 4f)
        line(12f, 10f, 12f, 13.8f)
        paint.style = Paint.Style.FILL
        canvas.drawCircle(12f, 16.5f, 1f, paint)
      }
      "offline" -> {
        canvas.drawArc(4f, 8f, 20f, 22f, -140f, 100f, false, paint)
        canvas.drawArc(7.5f, 12f, 16.5f, 20f, -140f, 100f, false, paint)
        paint.style = Paint.Style.FILL
        canvas.drawCircle(12f, 18f, 1.3f, paint)
        paint.style = Paint.Style.STROKE
        line(3.5f, 3.5f, 20.5f, 20.5f)
      }
      "newThread" -> {
        path(4f, 5f, 20f, 5f, 20f, 15.5f, 11f, 15.5f, 6.5f, 19.5f, 6.5f, 15.5f, 4f, 15.5f, 4f, 5f)
        line(12f, 8f, 12f, 12.5f)
        line(9.75f, 10.25f, 14.25f, 10.25f)
      }
      "open" -> {
        path(10f, 5f, 5f, 5f, 5f, 19f, 19f, 19f, 19f, 14f)
        path(14f, 5f, 19f, 5f, 19f, 10f)
        line(11f, 13f, 19f, 5f)
      }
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
      "keyboard" -> {
        canvas.drawRoundRect(2.5f, 5.5f, 21.5f, 18.5f, 2.5f, 2.5f, paint)
        line(6.5f, 9.5f, 6.5f, 9.5f)
        line(10.2f, 9.5f, 10.2f, 9.5f)
        line(13.8f, 9.5f, 13.8f, 9.5f)
        line(17.5f, 9.5f, 17.5f, 9.5f)
        line(7.5f, 12.5f, 7.5f, 12.5f)
        line(12f, 12.5f, 12f, 12.5f)
        line(16.5f, 12.5f, 16.5f, 12.5f)
        line(8f, 15.5f, 16f, 15.5f)
      }
      "screenShare" -> {
        canvas.drawRoundRect(6.5f, 2.5f, 17.5f, 21.5f, 2.5f, 2.5f, paint)
        line(10.5f, 18.5f, 13.5f, 18.5f)
        canvas.drawArc(9f, 7.5f, 15f, 13.5f, 200f, 140f, false, paint)
        paint.style = Paint.Style.FILL
        canvas.drawCircle(12f, 11.5f, 1.3f, paint)
        paint.style = Paint.Style.STROKE
      }
      "check" -> {
        path(5.5f, 12.5f, 10f, 17f, 18.5f, 7.5f)
      }
    }
    canvas.restore()
  }
}
