package expo.modules.t3mediabuttons

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Handler
import android.os.Looper
import kotlin.math.PI
import kotlin.math.min
import kotlin.math.sin

/** Each note lasts [NOTE_MS]; zero is silence. */
internal enum class MediaButtonTone(private vararg val notes: Int) {
  SILENCE(0, 0),
  ON(660, 990),
  OFF(990, 0, 660, 0, 440),
  REJECTED(220, 0, 220);

  fun play() {
    val samples = samples()
    val track = runCatching {
      AudioTrack.Builder()
        .setAudioAttributes(
          AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()
        )
        .setAudioFormat(
          AudioFormat.Builder()
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .setSampleRate(SAMPLE_RATE)
            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
            .build()
        )
        .setTransferMode(AudioTrack.MODE_STATIC)
        .setBufferSizeInBytes(samples.size * Short.SIZE_BYTES)
        .build()
    }.getOrNull() ?: return
    runCatching {
      track.write(samples, 0, samples.size)
      track.play()
    }
    // Bluetooth output can start late, so keep the track well past its nominal length.
    Handler(Looper.getMainLooper()).postDelayed({ track.release() }, notes.size * NOTE_MS + 1500L)
  }

  private fun samples(): ShortArray {
    val length = SAMPLE_RATE * NOTE_MS / 1000
    return ShortArray(length * notes.size) { index ->
      val offset = index % length
      val fade = min(1.0, min(offset, length - offset) / FADE_SAMPLES)
      val wave = sin(2 * PI * notes[index / length] * offset / SAMPLE_RATE)
      (wave * fade * VOLUME * Short.MAX_VALUE).toInt().toShort()
    }
  }

  private companion object {
    const val SAMPLE_RATE = 44_100
    const val NOTE_MS = 100
    const val FADE_SAMPLES = 400.0
    const val VOLUME = 0.35
  }
}
