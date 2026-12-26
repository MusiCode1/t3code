package expo.modules.t3mediabuttons

import android.content.Intent
import android.media.AudioManager
import android.media.session.MediaSession
import android.view.KeyEvent
import expo.modules.audio.MediaButtonInterceptor
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class T3MediaButtonsModule : Module() {
  private var session: MediaSession? = null
  private var claimed = emptySet<Int>()
  private val claim: (KeyEvent) -> Boolean = { key ->
    val matches = key.keyCode in claimed
    if (matches && key.action == KeyEvent.ACTION_DOWN && key.repeatCount == 0) {
      sendEvent("onButton", mapOf("keyCode" to key.keyCode, "at" to key.eventTime.toDouble()))
    }
    matches
  }

  override fun definition() = ModuleDefinition {
    Name("T3MediaButtons")
    Events("onButton")
    OnDestroy { release() }

    AsyncFunction("listen") { keyCodes: List<Int> ->
      val context = appContext.reactContext ?: return@AsyncFunction false
      claimed = keyCodes.toSet()
      MediaButtonInterceptor.handler = claim
      if (session == null) {
        // With no playback state, Android prefers this app's player sessions whenever one exists.
        session = MediaSession(context, "T3MediaButtons").apply {
          setCallback(object : MediaSession.Callback() {
            override fun onMediaButtonEvent(intent: Intent) =
              MediaButtonInterceptor.intercept(intent) || super.onMediaButtonEvent(intent)
          })
          isActive = true
        }
        // Android sends media keys to the app that most recently started playing audio.
        if (keyCodes.size > 4 || !context.getSystemService(AudioManager::class.java).isMusicActive) MediaButtonTone.SILENCE.play()
      }
      true
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("stop") { release() }.runOnQueue(Queues.MAIN)

    AsyncFunction("playCue") { name: String ->
      when (name) {
        "on" -> MediaButtonTone.ON
        "off" -> MediaButtonTone.OFF
        else -> MediaButtonTone.REJECTED
      }.play()
    }.runOnQueue(Queues.MAIN)
  }

  private fun release() {
    if (MediaButtonInterceptor.handler === claim) MediaButtonInterceptor.handler = null
    claimed = emptySet()
    session?.release()
    session = null
  }
}
