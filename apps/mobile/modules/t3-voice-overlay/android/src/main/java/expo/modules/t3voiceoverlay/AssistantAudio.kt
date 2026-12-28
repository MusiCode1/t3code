package expo.modules.t3voiceoverlay

import android.content.Context
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.net.Uri
import android.os.Handler
import android.os.Looper
import expo.modules.audio.RecordingAudio
import java.io.File
import expo.modules.t3voiceoverlay.AssistantWav.BLOCK
import expo.modules.t3voiceoverlay.AssistantWav.RATE
import kotlin.concurrent.thread

internal object AssistantAudio {
  private val main = Handler(Looper.getMainLooper())
  private class Take {
    @Volatile var stop = false
    @Volatile var discard = false
  }
  private var current: Take? = null
  val active get() = current != null

  fun copy(context: Context, uri: Uri, project: String, wakeWord: String): File? {
    if (uri.scheme != "content" || uri.authority.isNullOrBlank()) return null
    val file = File.createTempFile("sentence-", ".wav", context.filesDir)
    return AssistantWav.copy(file, { requireNotNull(context.contentResolver.openInputStream(uri)) }) {
      AssistantInbox.stage(context, project, it, wakeWord)
    }
  }

  fun stop(discard: Boolean = false) {
    current?.let { it.discard = discard || it.discard; it.stop = true }
  }

  fun start(context: Context, quiet: Int, cue: Boolean, project: String? = null, wakeWord: String = "", done: (File?) -> Unit) {
    if (active) return done(null)
    val take = Take()
    current = take
    thread(name = "Assistant microphone") {
      val focus = RecordingAudio.recorder { requireNotNull(context.getSystemService(AudioManager::class.java)) }
      var file: File? = null
      var recorder: AudioRecord? = null
      try {
        val audio = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE,
          AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT,
          maxOf(RATE * 4, AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)))
        recorder = audio
        focus.start { audio.startRecording() }
        check(audio.recordingState == AudioRecord.RECORDSTATE_RECORDING)
        InstantAssistant.mark(context, "microphone")
        if (cue) main.post { if (!take.stop) MediaButtonTone.ON.play() }
        val destination = File.createTempFile("capture-", ".wav", context.filesDir)
        file = destination
        val detector = if (quiet > 0) WordNet(context.assets.open("vad.tflite").use { it.readBytes() }) else null
        val sentence = Sentence(quiet)
        val history = ShortArray(8 * BLOCK)
        var count = 0
        file = AssistantWav.capture(destination, { take.stop },
          { audio.read(it, 0, BLOCK, AudioRecord.READ_BLOCKING) },
          process = { block, n ->
            val levels = FloatArray(24) { i -> kotlin.math.abs(block[i * n / 24].toInt()) / 32768f }
            main.post { InstantAssistant.levels(levels) }
            if (detector == null) return@capture
            history.copyInto(history, 0, n, history.size)
            block.copyInto(history, history.size - n, 0, n)
            count = minOf(count + n, history.size)
            val scores = detector.scores(Features.of(history.copyOfRange(history.size - count, history.size)))
            for (score in scores.takeLast(10)) {
              if (take.stop) break
              when (sentence.next(score)) {
                Sentence.State.NOTHING_SAID -> { take.discard = true; take.stop = true }
                Sentence.State.DONE -> take.stop = true
                else -> Unit
              }
            }
          },
          stage = {
            if (!take.discard && project != null) AssistantInbox.stage(context, project, it, wakeWord) else it
          })
        if (file == null) take.discard = true
      } catch (_: Exception) {
        take.discard = true
      } finally {
        runCatching { recorder?.release() }
        focus.close()
        main.post {
          current = null
          if (take.discard) file?.let(AssistantInbox::discard)
          if (cue) (if (take.discard) MediaButtonTone.REJECTED else MediaButtonTone.OFF).play()
          done(file?.takeUnless { take.discard })
        }
      }
    }
  }
}
