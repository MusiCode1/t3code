package expo.modules.t3voiceoverlay

import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class T3PcmVoiceModule : Module() {
  private val lock = Any()
  private var active: PcmVoiceCallEngine? = null

  override fun definition() = ModuleDefinition {
    Name("T3PcmVoice")
    Events("onState")

    Function("isAvailable") {
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && appContext.reactContext != null
    }

    AsyncFunction("start") { callId: String, url: String ->
      val context = appContext.reactContext?.applicationContext ?: return@AsyncFunction false
      val previous = synchronized(lock) {
        active.also { active = null }
      }
      previous?.stop()
      val engine = PcmVoiceCallEngine(context, callId, url) { state, detail ->
        if (state == "closed" || state == "error") {
          synchronized(lock) {
            if (active?.callId == callId) active = null
          }
        }
        val payload = buildMap<String, Any> {
          put("callId", callId)
          put("state", state)
          if (detail != null) put("detail", detail)
        }
        runCatching { sendEvent("onState", payload) }
      }
      synchronized(lock) { active = engine }
      engine.start()
    }

    AsyncFunction("setMuted") { callId: String, muted: Boolean ->
      synchronized(lock) {
        if (active?.callId == callId) active?.setMuted(muted)
      }
    }

    AsyncFunction("stop") { callId: String? ->
      val current = synchronized(lock) {
        val candidate = active
        if (candidate != null && (callId == null || candidate.callId == callId)) {
          active = null
          candidate
        } else {
          null
        }
      }
      current?.stop()
    }

    OnDestroy {
      val current = synchronized(lock) {
        active.also { active = null }
      }
      current?.stop()
    }
  }
}
