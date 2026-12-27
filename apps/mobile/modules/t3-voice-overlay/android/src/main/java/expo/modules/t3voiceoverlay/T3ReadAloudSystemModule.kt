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
  private val main = Handler(Looper.getMainLooper())
  override fun definition() = ModuleDefinition {
    Name("T3ReadAloudSystem")

    AsyncFunction("synthesize") { id: String, text: String, locale: String, voice: String, promise: Promise ->
      val context = appContext.reactContext
      main.post {
        val safeId = runCatching { UUID.fromString(id).toString() == id }.getOrDefault(false)
        if (context == null || !safeId || PhoneAnnouncement.contains(id) ||
          text.isBlank() || text.length > TextToSpeech.getMaxSpeechInputLength()
        ) {
          promise.reject("speech-input", "Cannot synthesize this text with system voices.", null)
        } else {
          PhoneAnnouncement.submit(context, id, text, locale, voice, promise)
        }
      }
    }

    Function("cancel") { id: String -> main.post { PhoneAnnouncement.cancel(id) } }
    OnDestroy { main.post { PhoneAnnouncement.shutdown() } }
  }
}

// The system reader serializes file synthesis and offline alerts on the same engine.
internal object PhoneAnnouncement {
  private data class Job(
    val text: String,
    val locale: String,
    val voice: String,
    val file: File,
    val promise: Promise?,
    val key: String? = null,
    val context: android.content.Context? = null,
    val expires: Long = 0,
    val template: String = "",
    val label: String? = null,
    val rule: String? = null,
  )

  private val main = Handler(Looper.getMainLooper())
  private val jobs = linkedMapOf<String, Job>()
  fun contains(id: String) = jobs.containsKey(id)
  private var engine: TextToSpeech? = null
  private var ready = false
  private var active: String? = null
  var duck = true
  private var release: (() -> Unit)? = null
  private val retry = Runnable { next() }
  private var named = false
  private fun locked(context: android.content.Context) =
    context.getSystemService(android.app.KeyguardManager::class.java)?.isDeviceLocked != false ||
      context.getSystemService(android.os.PowerManager::class.java)?.isInteractive != true
  private val monitor = object : Runnable {
    override fun run() {
      val id = active ?: return
      val context = jobs[id]?.context ?: return
      if (context.speechBusyForAlert() || (named && locked(context))) cancel(id) else main.postDelayed(this, 100)
    }
  }

  fun enqueue(context: android.content.Context, key: String, text: String, template: String, label: String?, rule: String) {
    if (jobs.values.count { it.key != null } >= 20) return
    submit(context, UUID.randomUUID().toString(), text, Locale.getDefault().toLanguageTag(), "", null, key, template, label, rule)
  }

  fun removeRule(rule: String) = jobs.filterValues { it.rule == rule }.keys.toList().forEach(::cancel)
  fun remove(key: String) = jobs.filterValues { it.key == key }.keys.toList().forEach(::cancel)
  fun clear() = jobs.filterValues { it.key != null }.keys.toList().forEach(::cancel)
  fun cancel(id: String) {
    if (active == id) engine?.stop()
    finish(id, false)
  }

  fun shutdown() {
    ready = false
    engine?.stop()
    engine?.shutdown()
    engine = null
    while (jobs.isNotEmpty()) finish(jobs.keys.first(), false)
  }

  fun submit(context: android.content.Context, id: String, text: String, locale: String,
             voice: String, promise: Promise?, key: String? = null,
             template: String = "", label: String? = null, rule: String? = null) {
    jobs[id] = Job(text, locale, voice, File(context.cacheDir, "t3-system-speech-$id.wav"), promise,
      key, context.applicationContext.takeIf { key != null }, android.os.SystemClock.elapsedRealtime() + 120000, template, label, rule)
    if (engine == null) {
      val created = TextToSpeech(context.applicationContext) { status ->
        main.post {
          if (status == TextToSpeech.SUCCESS) {
            engine?.setOnUtteranceProgressListener(listener)
            ready = true
            next()
          } else shutdown()
        }
      }
      engine = created
    }
    next()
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
    if (!ready || active != null) return
    val (id, job) = jobs.entries.firstOrNull { it.value.key == null } ?: jobs.entries.firstOrNull() ?: return
    if (job.context != null) {
      if (android.os.SystemClock.elapsedRealtime() >= job.expires) return finish(id, false)
      if (job.context.speechBusy()) {
        main.removeCallbacks(retry)
        main.postDelayed(retry, 500)
        return
      }
      val manager = job.context.getSystemService(android.media.AudioManager::class.java) ?: return finish(id, false)
      release = expo.modules.audio.SpeechAudioRequest.acquire(manager, duck) { change ->
        if (change < 0 && active == id) cancel(id)
      } ?: return finish(id, false)
    }
    val language = Locale.forLanguageTag(job.locale)
    val selected = if (job.voice.isEmpty()) null else tts.voices?.firstOrNull { it.name == job.voice }
    val available = if (job.voice.isEmpty()) tts.setLanguage(language) >= TextToSpeech.LANG_AVAILABLE
      else selected != null && !selected.isNetworkConnectionRequired &&
        tts.setVoice(selected) == TextToSpeech.SUCCESS
    val offlineVoice = tts.voice?.isNetworkConnectionRequired == false
    active = id
    if (!available || !offlineVoice) return finish(id, false)
    val result = if (job.key == null) tts.synthesizeToFile(job.text, Bundle(), job.file, id)
      else {
        val phrase = PhonePolicy.phrase(job.context == null || locked(job.context), job.text, job.template, job.label)
        named = phrase != job.text
        tts.speak(phrase, TextToSpeech.QUEUE_ADD, Bundle(), id)
      }
    if (result != TextToSpeech.SUCCESS) finish(id, false)
    else if (job.key != null) main.post(monitor)
  }

  private fun finish(id: String, success: Boolean) {
    val job = jobs.remove(id) ?: return
    if (active == id) {
      main.removeCallbacks(monitor)
      active = null
      named = false
      release?.invoke()
      release = null
    }
    if (success) job.promise?.resolve(job.file.absolutePath)
    else {
      job.file.delete()
      job.promise?.reject("speech-unavailable", "The selected offline system voice is unavailable.", null)
    }
    next()
  }
}
