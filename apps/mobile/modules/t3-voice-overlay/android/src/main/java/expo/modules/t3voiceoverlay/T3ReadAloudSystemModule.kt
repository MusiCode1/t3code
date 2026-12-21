package expo.modules.t3voiceoverlay

import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.Locale
import java.util.UUID

class T3ReadAloudSystemModule : Module() {
  private data class Job(
    val text: String,
    val locale: String,
    val voice: String,
    val file: File,
    val promise: Promise,
  )

  private val main = Handler(Looper.getMainLooper())
  private val jobs = linkedMapOf<String, Job>()
  private var engine: TextToSpeech? = null
  private var ready = false
  private var active: String? = null
  private var destroyed = false

  override fun definition() = ModuleDefinition {
    Name("T3ReadAloudSystem")

    AsyncFunction("synthesize") { id: String, text: String, locale: String, voice: String, promise: Promise ->
      val context = appContext.reactContext
      main.post {
        val safeId = runCatching { UUID.fromString(id).toString() == id }.getOrDefault(false)
        if (context == null || destroyed || !safeId || jobs.containsKey(id) ||
          text.isBlank() || text.length > TextToSpeech.getMaxSpeechInputLength()
        ) {
          promise.reject("speech-input", "Cannot synthesize this text with system voices.", null)
        } else {
          jobs[id] = Job(text, locale, voice, File(context.cacheDir, "t3-system-speech-$id.wav"), promise)
          if (engine == null) {
            engine = TextToSpeech(context.applicationContext) { status ->
              main.post {
                if (!destroyed && status == TextToSpeech.SUCCESS) {
                  engine?.setOnUtteranceProgressListener(listener)
                  ready = true
                  next()
                } else {
                  while (jobs.isNotEmpty()) finish(jobs.keys.first(), false)
                  engine?.shutdown()
                  engine = null
                }
              }
            }
          }
          next()
        }
      }
    }

    Function("cancel") { id: String ->
      main.post {
        if (active == id) engine?.stop()
        finish(id, false)
      }
    }

    OnDestroy {
      main.post {
        destroyed = true
        ready = false
        engine?.stop()
        engine?.shutdown()
        engine = null
        while (jobs.isNotEmpty()) finish(jobs.keys.first(), false)
      }
    }
  }

  private val listener = object : UtteranceProgressListener() {
    override fun onStart(id: String) = Unit
    override fun onDone(id: String) { main.post { finish(id, true) } }
    @Deprecated("Required by UtteranceProgressListener")
    override fun onError(id: String) { main.post { finish(id, false) } }
    override fun onError(id: String, code: Int) { main.post { finish(id, false) } }
    override fun onStop(id: String, interrupted: Boolean) { main.post { finish(id, false) } }
  }

  private fun next() {
    val tts = engine ?: return
    if (!ready || active != null || destroyed) return
    val (id, job) = jobs.entries.firstOrNull() ?: return
    val language = Locale.forLanguageTag(job.locale)
    val selected = if (job.voice.isEmpty()) null else tts.voices?.firstOrNull { it.name == job.voice }
    val available = if (job.voice.isEmpty()) tts.setLanguage(language) >= TextToSpeech.LANG_AVAILABLE
      else selected != null && !selected.isNetworkConnectionRequired &&
        tts.setVoice(selected) == TextToSpeech.SUCCESS
    val offlineVoice = tts.voice?.isNetworkConnectionRequired == false
    active = id
    if (!available || !offlineVoice ||
      tts.synthesizeToFile(job.text, Bundle(), job.file, id) != TextToSpeech.SUCCESS
    ) finish(id, false)
  }

  private fun finish(id: String, success: Boolean) {
    val job = jobs.remove(id) ?: return
    if (active == id) active = null
    if (success) job.promise.resolve(job.file.absolutePath)
    else {
      job.file.delete()
      job.promise.reject("speech-unavailable", "The selected offline system voice is unavailable.", null)
    }
    next()
  }
}
