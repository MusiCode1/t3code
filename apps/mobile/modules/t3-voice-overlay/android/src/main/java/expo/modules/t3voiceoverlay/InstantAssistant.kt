package expo.modules.t3voiceoverlay

import android.app.Activity
import android.content.Context
import com.facebook.react.ReactApplication
import com.facebook.react.interfaces.fabric.ReactSurface
import expo.modules.kotlin.Promise
import java.util.UUID
import org.json.JSONObject

/** Lets the button of a mounted conversation finish a take that Android started without it. */
object AssistantTake {
  fun finish() = InstantAssistant.action("record")
}

/** Owns the pre-React part of a launch. All transitions run on Android's main thread. */
internal object InstantAssistant {
  private var surface: ReactSurface? = null
  var changed: ((Int?) -> Unit)? = null
  var lockPanel: LockedAssistant? = null
  private val delivery = AssistantHandoff()
  private var sending = false
  private var awaiting = false

  fun mark(context: Context, event: String) {
    if (context.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0)
      android.util.Log.i("AssistantTiming", event)
  }
  private var settings = JSONObject()
  private var sequence = 0
  @Volatile private var request: Map<String, Any>? = null
  private val extras = mutableListOf<AssistantInbox.Entry>()
  private val recentSentences = linkedSetOf<String>()
  var session: String? = null
    private set
  val busy get() = AssistantAudio.active || sending || awaiting
  fun settings(context: Context) = context.getSharedPreferences("assistant", Context.MODE_PRIVATE)
  fun config(context: Context) = JSONObject(settings(context).getString("configuration", "{}") ?: "{}")
  fun label(key: String) = settings.optString(key, key)
  fun current() = request
  fun recoverSaved() {
    show("saved")
    changed?.invoke(null)
  }

  fun release(entry: AssistantInbox.Entry?) {
    if (entry == null) return
    assistantInbox.release(entry)
    changed?.invoke(null)
  }

  fun files(bridge: AssistantInbox.Bridge) = extras.mapNotNull(bridge::offer).also { extras.clear() }

  fun levels(values: FloatArray) {
    lockPanel?.wave?.setLiveLevels(values)
    VoiceOverlayService.updateAudioLevels(values)
  }

  private fun snapshot(kind: String): Map<String, Any> {
    fun button(action: String, icon: String, key: String) =
      mapOf("slot" to "red", "action" to action, "icon" to icon, "label" to label(key), "enabled" to true)
    val red = if (kind == "recording") button("record","send","send")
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

  fun launch(activity: Activity, mode: String, fresh: Boolean, locked: Boolean, sentence: AssistantInbox.Entry?, source: String?, wakeWord: String, ready: (Boolean) -> Unit) {
    if (sentence != null) {
      if (source == null || !recentSentences.add(source)) { assistantInbox.release(sentence, discard = true); ready(false); return }
      if (recentSentences.size > 32) recentSentences.remove(recentSentences.first())
      if (busy || VoiceAssistantLaunch.busy) {
        extras.add(sentence)
        changed?.invoke(null)
        ready(false)
        return
      }
    } else if (busy || VoiceAssistantLaunch.busy) { ready(false); return }
    settings = config(activity)
    if (sentence != null && sentence.data.optString("project") != settings.optString("project")) {
      release(sentence)
      ready(false)
      return
    }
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
        release(sentence)
        MediaButtonTone.REJECTED.play()
        ready(false)
        return
      }
      mark(context, if (reuse) "reuse" else "attached")
      delivery.end()?.let(::release)
      val number = ++sequence
      if (mode == "record" || sentence != null) delivery.begin(number, sentence)
      request = mapOf("id" to number, "session" to id, "mode" to mode, "fresh" to fresh,
        "captured" to (mode != "record"), "locked" to locked, "wakeWord" to wakeWord, "project" to settings.optString("project"))
      if (mode != "live") {
        android.os.Handler(activity.mainLooper).postDelayed({
          if (session == id && sequence == number && delivery.pending != null) show("saved")
        }, 10000)
      }
      if (mode == "record") {
        show("recording")
        AssistantAudio.start(context, settings.optInt("quiet",2000), true, number.toString(),
          settings.optString("project"), wakeWord) { result ->
          val file = result.entry
          if (session != id || request?.get("id") != number) {
            release(file)
            if (result.saved) changed?.invoke(null)
            return@start
          }
          MediaKeyListener.releaseEarly()
          if (file == null) {
            cancel(number, if (result.saved) "saved" else "ready")
          } else {
            if (!delivery.captured(number, file)) return@start release(file)
            request = requireNotNull(request) + ("captured" to true)
            show(if (sending) "sending" else "saved")
            changed?.invoke(null)
          }
        }
        val keys = settings.optJSONArray("keys")
        if (keys != null && !reuse) {
          MediaKeyListener.beforeReact(context, (0 until keys.length()).map { keys.getInt(it) }.toSet()) {
            if (session == id) AssistantAudio.stop(id = number.toString())
          }
        }
      } else show(if (mode == "live") "connecting" else "sending")
      VoiceOverlayService.setVisible(!locked, true)
      if (surface == null) {
        val host = (context as ReactApplication).reactHost
        val display = requireNotNull(activity.getSystemService(android.hardware.display.DisplayManager::class.java)).getDisplay(0)
        surface = host?.createSurface(context.createDisplayContext(display), "AssistantVoice", null)
        surface?.start()
      } else changed?.invoke(null)
      ready(true)
    }
    if (reuse) begin(true) else VoiceOverlayService.start(activity, snapshot("opening"), ::begin)
  }

  fun action(action: String): Boolean {
    if (AssistantAudio.active && (action == "record" || action == "cancelRecording")) {
      AssistantAudio.stop(action == "cancelRecording")
      return true
    }
    return false
  }

  fun awaitFile(id: Int, bridge: AssistantInbox.Bridge, promise: Promise) {
    delivery.await(id) { entry ->
      val value = entry?.let(bridge::offer)
      if (value != null) {
        awaiting = false
        sending = true
        show("sending")
      }
      promise.resolve(value)
    }
  }

  private fun cancel(id: Int, status: String) {
    if (request?.get("id") != id) return
    request = null
    show(status)
    sending = false
    awaiting = false
    AssistantAudio.stop(id = id.toString())
    MediaKeyListener.releaseEarly()
    assistantInbox.release(delivery.end())
    releaseExtras()
    changed?.invoke(id)
  }

  fun complete(id: Int, failed: Boolean) {
    if (request?.get("id") != id) return
    if (failed) {
      cancel(id, if (delivery.pending != null || sending) "saved" else "failed")
      return
    }
    sending = false
    awaiting = false
    release(delivery.end())
  }

  private fun releaseExtras() {
    extras.forEach { assistantInbox.release(it) }
    extras.clear()
  }

  fun cancelRecording() {
    val cancelled = request?.get("id") as? Int
    request = null
    AssistantAudio.stop(discard = true)
    assistantInbox.release(delivery.end(), discard = true)
    changed?.invoke(cancelled)
  }

  fun closed(id: String?) {
    if (id == null || id != session) return
    val cancelled = request?.get("id") as? Int
    session = null
    request = null
    awaiting = false
    sending = false
    AssistantAudio.stop(interrupted = true)
    assistantInbox.release(delivery.end())
    releaseExtras()
    changed?.invoke(cancelled)
    MediaKeyListener.releaseEarly()
    SharedPhoneService.recordButton(emptySet()) { false }
    lockPanel?.close()
    surface?.stop()
    surface = null
  }
}
