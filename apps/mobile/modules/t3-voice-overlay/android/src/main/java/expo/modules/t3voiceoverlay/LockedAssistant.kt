package expo.modules.t3voiceoverlay

import android.app.Activity
import android.graphics.Color
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/** Only fixed labels and levels belong on a secure lock screen. */
internal class LockedAssistant(private val activity: Activity) {
  val status = TextView(activity).apply { textSize = 20f; setTextColor(Color.WHITE); gravity = Gravity.CENTER }
  val wave = VoiceOverlayWaveformView(activity).apply {
    configure(VoiceOverlayWaveformView.Mode.LIVE, Color.WHITE, Color.GRAY)
  }
  init {
    val size = (56 * activity.resources.displayMetrics.density).toInt()
    val panel = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      setBackgroundColor(0xe6202020.toInt())
      addView(status, -1, size)
      addView(wave, -1, size)
      addView(Button(activity).apply {
        text = InstantAssistant.label("send")
        setOnClickListener {
          if (AssistantAudio.active) AssistantAudio.stop()
          else VoiceOverlayService.emit?.invoke("record", InstantAssistant.session)
        }
      })
      addView(Button(activity).apply {
        text = InstantAssistant.label("cancel")
        setOnClickListener {
          InstantAssistant.cancelRecording()
          VoiceOverlayService.stop(activity, InstantAssistant.session)
          close()
        }
      })
    }
    activity.setContentView(panel)
  }
  fun close() {
    if (InstantAssistant.lockPanel === this) InstantAssistant.lockPanel = null
    activity.finish()
  }
}
