package expo.modules.audio

import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Handler
import android.os.Looper

object SpeechAudioRequest {
  private val handler = Handler(Looper.getMainLooper())

  fun after(delay: Long, task: () -> Unit): () -> Unit {
    val runnable = Runnable { task() }
    handler.postDelayed(runnable, delay)
    return { handler.removeCallbacks(runnable) }
  }

  fun acquire(manager: AudioManager, duck: Boolean, change: (Int) -> Unit): (() -> Unit)? {
    val gain = if (duck) AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK else AudioManager.AUDIOFOCUS_GAIN_TRANSIENT
    val request = AudioFocusRequest.Builder(gain)
      .setAudioAttributes(AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build())
      .setWillPauseWhenDucked(true)
      .setOnAudioFocusChangeListener({ change(it) }, handler)
      .build()
    val release: () -> Unit = { manager.abandonAudioFocusRequest(request) }
    if (manager.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return release
    release()
    return null
  }
}

object RecordingAudio {
  private val handoff = RecordingHandoff()
  @Volatile var onActive: ((Boolean) -> Unit)? = null

  private fun request(manager: AudioManager, handsFree: Boolean = false) = RecordingRequest(handsFree) { yieldFocus ->
    // A competing player may be a deliberate user action. Keep recording, never re-request.
    runCatching {
      SpeechAudioRequest.acquire(manager, false) { change -> if (change < 0) yieldFocus() }
    }.getOrNull()
  }

  fun reserve(id: String, manager: AudioManager, handsFree: Boolean) =
    handoff.reserve(id) { request(manager, handsFree) }
  fun cancel(id: String) = handoff.cancel(id)

  fun recorder(manager: () -> AudioManager) = VoiceMessageFocus(
    acquire = { handoff.take { request(manager()) } },
    activate = {
      MediaButtonInterceptor.recording = true
      onActive?.invoke(true)
      val stop: () -> Unit = {
        MediaButtonInterceptor.recording = false
        onActive?.invoke(false)
      }
      stop
    }
  )
}
