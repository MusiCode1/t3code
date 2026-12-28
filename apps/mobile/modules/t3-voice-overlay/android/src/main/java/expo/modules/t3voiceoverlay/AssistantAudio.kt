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
import expo.modules.audio.VoiceMessageFocus
import expo.modules.t3voiceoverlay.AssistantWav.BLOCK
import expo.modules.t3voiceoverlay.AssistantWav.RATE
import kotlin.concurrent.thread

internal object AssistantAudio {
  private val main = Handler(Looper.getMainLooper())
  private class Take(val id: String) {
    @Volatile var stop = false
    @Volatile var discard = false
    @Volatile var interrupted = false
  }
  private var current: Take? = null
  val active get() = current != null

  data class Result(val entry: AssistantInbox.Entry?, val saved: Boolean = false)

  fun copy(context: Context, uri: Uri, project: String, wakeWord: String): Result {
    if (uri.scheme != "content" || uri.authority.isNullOrBlank()) return Result(null)
    val entry = runCatching { assistantInbox.begin(context.filesDir, project, wakeWord, false) }
      .getOrNull() ?: return Result(null)
    val copied = AssistantWav.copy(entry.file, {
      requireNotNull(context.contentResolver.openInputStream(uri))
    }, entry::stage)
    if (copied != null) return Result(entry)
    assistantInbox.release(entry)
    return Result(null, entry.file.exists())
  }

  fun stop(discard: Boolean = false, id: String? = null, interrupted: Boolean = false) {
    current?.takeIf { id == null || it.id == id }?.let {
      if (discard) it.discard = true
      if (interrupted) it.interrupted = true
      it.stop = true
    }
  }

  fun start(
    context: Context, quiet: Int, cue: Boolean, id: String, project: String? = null,
    wakeWord: String? = null, environmentId: String? = null, threadId: String? = null,
    done: (Result) -> Unit,
  ) {
    if (active) return done(Result(null))
    val take = Take(id)
    current = take
    thread(name = "Assistant microphone") {
      var focus: VoiceMessageFocus? = null
      var recorder: AudioRecord? = null
      var entry: AssistantInbox.Entry? = null
      var completed = false
      try {
        val destination = assistantInbox.begin(context.filesDir, project, wakeWord, true, environmentId, threadId)
        entry = destination
        focus = RecordingAudio.recorder { requireNotNull(context.getSystemService(AudioManager::class.java)) }
        val audio = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE,
          AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT,
          maxOf(RATE * 4, AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)))
        recorder = audio
        focus.start { audio.startRecording() }
        check(audio.recordingState == AudioRecord.RECORDSTATE_RECORDING)
        InstantAssistant.mark(context, "microphone")
        if (cue) main.post { if (!take.stop) MediaButtonTone.ON.play() }
        val detector = if (quiet > 0) WordNet(context.assets.open("vad.tflite").use { it.readBytes() }) else null
        val sentence = Sentence(quiet)
        val history = ShortArray(8 * BLOCK)
        var count = 0
        completed = AssistantWav.capture(destination.file, { take.stop },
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
          stage = destination::stage) != null
      } catch (_: Exception) {
        completed = false
      } finally {
        runCatching { recorder?.release() }
        runCatching { focus?.close() }
        val finished = entry
        main.post {
          current = null
          val result = when {
            finished == null -> Result(null)
            take.discard || finished.file.length() < 46 -> {
              assistantInbox.release(finished, discard = true)
              Result(null)
            }
            !completed || take.interrupted -> {
              assistantInbox.release(finished)
              Result(null, saved = true)
            }
            else -> Result(finished)
          }
          if (cue) runCatching { (if (result.entry == null) MediaButtonTone.REJECTED else MediaButtonTone.OFF).play() }
          done(result)
        }
      }
    }
  }
}
