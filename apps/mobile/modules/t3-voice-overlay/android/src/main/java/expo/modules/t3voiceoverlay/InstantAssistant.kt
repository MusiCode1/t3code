package expo.modules.t3voiceoverlay

import android.app.Activity
import android.content.Context
import android.net.Uri
import com.facebook.react.ReactApplication
import com.facebook.react.interfaces.fabric.ReactSurface
import expo.modules.kotlin.Promise
import java.io.File
import java.util.UUID
import org.json.JSONObject

/** Owns the pre-React part of a launch. All transitions run on Android's main thread. */
internal object InstantAssistant {
  private var surface: ReactSurface? = null
  var changed: (() -> Unit)? = null
  var lockPanel: LockedAssistant? = null
  private var waiter: Promise? = null
  private var pending: File? = null
  private var sending = false
  private var awaiting = false
  private var failedBeforeCapture = false

  fun mark(context: Context, event: String) {
    if (context.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0)
      android.util.Log.i("AssistantTiming", event)
  }
  private var settings = JSONObject()
  private var sequence = 0
  private var request: Map<String, Any>? = null
  private val extras = mutableListOf<File>()
  private val recentSentences = linkedSetOf<String>()
  var session: String? = null
    private set
  val busy get() = AssistantAudio.active || sending || awaiting
  fun settings(context: Context) = context.getSharedPreferences("assistant", Context.MODE_PRIVATE)
  fun config(context: Context) = JSONObject(settings(context).getString("configuration", "{}") ?: "{}")
  fun label(key: String) = settings.optString(key, key)
  fun current() = request
  fun recover(context: Context, project: String): List<String> =
    AssistantInbox.recover(context, project)

  fun files(): List<String> = extras.map { Uri.fromFile(it).toString() }.also { extras.clear() }
  fun levels(values: FloatArray) {
    lockPanel?.wave?.setLiveLevels(values)
    VoiceOverlayService.updateAudioLevels(values)
  }

  private fun snapshot(kind: String): Map<String, Any> {
    fun button(action: String, icon: String, key: String) =
      mapOf("slot" to "red", "action" to action, "icon" to icon, "label" to label(key), "enabled" to true)
    val red = if (kind == "retry") button("sendSaved","send","retry")
      else if (kind == "recording") button("record","send","send")
      else button("end","close","cancel")
    return mapOf("sessionId" to requireNotNull(session), "microphoneService" to true,
      "panelTitle" to label("title"), "endLabel" to label("cancel"), "kind" to kind,
      "status" to label(kind), "compactRed" to red, "slots" to listOf(red))
  }
  fun show(kind: String) {
    if (session == null) return
    lockPanel?.status?.text = label(kind)
    VoiceOverlayService.update(snapshot(kind))
  }

  fun launch(activity: Activity, mode: String, fresh: Boolean, locked: Boolean, sentence: File?, source: String?, wakeWord: String, ready: (Boolean) -> Unit) {
    if (sentence != null) {
      if (source == null || !recentSentences.add(source)) { AssistantInbox.discard(sentence); ready(false); return }
      if (recentSentences.size > 32) recentSentences.remove(recentSentences.first())
      if (busy || VoiceAssistantLaunch.busy) {
        extras.add(sentence)
        changed?.invoke()
        ready(false)
        return
      }
    } else if (busy || VoiceAssistantLaunch.busy) { ready(false); return }
    settings = config(activity)
    val id = session ?: UUID.randomUUID().toString()
    val reuse = session != null
    session = id
    awaiting = true
    val context = activity.applicationContext
    fun begin(ok: Boolean) {
      if (!ok) {
        session = null
        awaiting = false
        if (source != null) recentSentences.remove(source)
        AssistantInbox.release(sentence)
        MediaButtonTone.REJECTED.play()
        ready(false)
        return
      }
      mark(context, if (reuse) "reuse" else "attached")
      failedBeforeCapture = false
      pending = sentence
      val number = ++sequence
      request = mapOf("id" to number, "session" to id, "mode" to mode, "fresh" to fresh,
        "locked" to locked, "wakeWord" to wakeWord, "project" to settings.optString("project"))
      if (mode != "live") {
        android.os.Handler(activity.mainLooper).postDelayed({
          if (session == id && sequence == number && pending != null && !failedBeforeCapture) show("saved")
        }, 10000)
      }
      if (mode == "record") {
        show("recording")
        AssistantAudio.start(context, settings.optInt("quiet",2000), true, settings.optString("project"), wakeWord) { file ->
          if (session == id && sequence == number) {
            MediaKeyListener.releaseEarly()
            pending = file
            when {
              file == null -> { awaiting = false; show("ready") }
              failedBeforeCapture -> show("retry")
              else -> show(if (waiter == null) "saved" else "sending")
            }
            settle()
          } else if (file != null) AssistantInbox.discard(file)
        }
        val keys = settings.optJSONArray("keys")
        if (keys != null && !reuse) {
          MediaKeyListener.beforeReact(context, (0 until keys.length()).map { keys.getInt(it) }.toSet()) {
            if (session == id && sequence == number && AssistantAudio.active) AssistantAudio.stop()
          }
        }
      } else show(if (mode == "live") "connecting" else "sending")
      VoiceOverlayService.setVisible(!locked, true)
      if (surface == null) {
        val host = (context as ReactApplication).reactHost
        val display = requireNotNull(activity.getSystemService(android.hardware.display.DisplayManager::class.java)).getDisplay(0)
        surface = host?.createSurface(context.createDisplayContext(display), "AssistantVoice", null)
        surface?.start()
      } else changed?.invoke()
      ready(true)
    }
    if (reuse) begin(true) else VoiceOverlayService.start(activity, snapshot("opening"), ::begin)
  }

  fun action(action: String): Boolean {
    if (action == "sendSaved" && pending != null) { retry(); return true }
    if (AssistantAudio.active && (action == "record" || action == "cancelRecording")) {
      AssistantAudio.stop(action == "cancelRecording")
      return true
    }
    return false
  }

  private fun retry() {
    val old = request ?: return
    if (pending == null || sending) return
    failedBeforeCapture = false
    request = old + mapOf("id" to ++sequence, "retry" to true)
    awaiting = true
    changed?.invoke()
  }

  fun awaitFile(id: Int, promise: Promise) {
    if (id != sequence || waiter != null) { promise.resolve(null); return }
    waiter = promise
    settle()
  }

  private fun settle() {
    if (AssistantAudio.active) return
    val promise = waiter ?: return
    waiter = null
    val file = pending
    pending = null
    awaiting = false
    sending = file != null
    promise.resolve(file?.let { Uri.fromFile(it).toString() })
  }

  fun complete(id: Int, failed: Boolean) {
    if (id != sequence) return
    sending = false
    if (failed && AssistantAudio.active) failedBeforeCapture = true
    if (failed && pending != null) {
      failedBeforeCapture = true
      show("retry")
    } else if (!AssistantAudio.active) {
      awaiting = false
      if (failed) show("failed")
    }
  }

  fun closed(id: String?) {
    if (id == null || id != session) return
    session = null
    request = null
    awaiting = false
    sending = false
    AssistantAudio.stop(true)
    waiter?.resolve(null)
    waiter = null
    AssistantInbox.release(pending)
    pending = null
    MediaKeyListener.releaseEarly()
    SharedPhoneService.recordButton(emptySet()) { false }
    lockPanel?.close()
    surface?.stop()
    surface = null
  }
}
