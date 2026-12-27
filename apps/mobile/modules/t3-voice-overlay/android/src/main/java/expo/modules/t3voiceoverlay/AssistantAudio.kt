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
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.concurrent.thread

internal object AssistantAudio {
  private const val RATE = 16000
  private const val BLOCK = 4800
  private const val LIMIT = 75 * RATE * 2
  private val main = Handler(Looper.getMainLooper())
  private class Take {
    @Volatile var stop = false
    @Volatile var discard = false
  }
  private var current: Take? = null
  val active get() = current != null

  private fun header(bytes: Int) = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN).apply {
    put("RIFF".toByteArray()).putInt(bytes + 36).put("WAVEfmt ".toByteArray())
    putInt(16).putShort(1).putShort(1).putInt(RATE).putInt(RATE * 2)
    putShort(2).putShort(16).put("data".toByteArray()).putInt(bytes)
  }.array()

  fun copy(context: Context, uri: Uri, project: String, wakeWord: String): File? {
    if (uri.scheme != "content" || uri.authority.isNullOrBlank()) return null
    val file = File.createTempFile("sentence-", ".wav", context.filesDir)
    try {
      val input = requireNotNull(context.contentResolver.openInputStream(uri))
      input.use { stream ->
        file.outputStream().use { output ->
          val buffer = ByteArray(16384)
          var size = 0
          while (true) {
            val count = stream.read(buffer)
            if (count < 0) break
            size += count
            require(count > 0 && size <= LIMIT + 44)
            output.write(buffer, 0, count)
          }
          require(size > 44 && size % 2 == 0)
        }
      }
      val actual = ByteArray(44)
      RandomAccessFile(file, "r").use { it.readFully(actual) }
      require(header(file.length().toInt() - 44).contentEquals(actual))
      return AssistantInbox.stage(context, project, file, wakeWord)
    } catch (_: Exception) {
      file.delete()
      return null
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
        RandomAccessFile(destination, "rw").use { output ->
          output.write(header(0))
          val detector = if (quiet > 0) WordNet(context.assets.open("vad.tflite").use { it.readBytes() }) else null
          val sentence = Sentence(quiet)
          val history = ShortArray(8 * BLOCK)
          val bytes = ByteBuffer.allocate(BLOCK * 2).order(ByteOrder.LITTLE_ENDIAN)
          val block = ShortArray(BLOCK)
          var count = 0
          while (!take.stop) {
            val n = audio.read(block, 0, BLOCK, AudioRecord.READ_BLOCKING)
            check(n > 0)
            bytes.clear()
            bytes.asShortBuffer().put(block, 0, n)
            output.write(bytes.array(), 0, n * 2)
            val levels = FloatArray(24) { i -> kotlin.math.abs(block[i * n / 24].toInt()) / 32768f }
            main.post { InstantAssistant.levels(levels) }
            if (detector == null) continue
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
          }
          require(output.length() > 44)
          output.seek(0)
          output.write(header(output.length().toInt() - 44))
        }
        if (!take.discard && project != null) file = AssistantInbox.stage(context, project, destination, wakeWord)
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
