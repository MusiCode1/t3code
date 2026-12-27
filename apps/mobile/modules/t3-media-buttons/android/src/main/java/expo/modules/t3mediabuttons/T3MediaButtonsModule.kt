package expo.modules.t3mediabuttons

import android.os.Handler
import android.os.Looper
import expo.modules.audio.RecordingAudio
import expo.modules.t3voiceoverlay.RecordPresses
import expo.modules.t3voiceoverlay.SharedPhoneService
import android.content.Intent
import android.media.AudioManager
import android.media.session.MediaSession
import android.media.session.PlaybackState
import expo.modules.audio.SpeechAudioRequest
import android.view.KeyEvent
import expo.modules.audio.MediaButtonInterceptor
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class T3MediaButtonsModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private var recording = false
  private val reservations = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
  private val recordingChanged: (Boolean) -> Unit = { active ->
    main.post {
      if (!destroyed && active == MediaButtonInterceptor.recording) setRecording(active)
    }
  }

  @Volatile private var destroyed = false

  private fun setRecording(active: Boolean) {
    if (recording == active) return
    recording = active
    if (active) {
      val context = appContext.reactContext ?: return
      openSession(context)
      session?.setPlaybackState(PlaybackState.Builder()
        .setActions(PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_PAUSE)
        .setState(PlaybackState.STATE_PLAYING, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1f).build())
      // Android selects a recently playing UID for AVRCP. A single short track marks the handoff.
      MediaButtonTone.SILENCE.play()
    } else if (speechOwner == null) {
      session?.setPlaybackState(null)
      if (claimed.isEmpty()) release()
    }
  }

  private var session: MediaSession? = null
  @Volatile private var claimed = emptySet<Int>()
  @Volatile private var ready = false
  private val emit: (KeyEvent) -> Boolean = { key ->
    val code = key.keyCode
    val at = key.eventTime.toDouble()
    main.post {
      if (!destroyed && code in claimed) sendEvent("onButton", mapOf("keyCode" to code, "at" to at))
    }
    true
  }
  private val claim: (KeyEvent) -> Boolean = { key ->
    val down = key.action == KeyEvent.ACTION_DOWN
    if ((!down && key.action != KeyEvent.ACTION_UP) || key.keyCode !in claimed) false
    else if (!ready) {
      // Button learning and live mute are session-only.
      if (down && key.repeatCount == 0) emit(key)
      true
    } else {
      when (SharedPhoneService.presses.decide(key.deviceId, key.keyCode, key.downTime,
        down, key.repeatCount, assigned = true, accessibility = false)) {
        RecordPresses.Decision.FIRE -> emit(key)
        RecordPresses.Decision.CONSUME -> true
        RecordPresses.Decision.PASS -> false
      }
    }
  }
  private val listener = MediaKeyListener({ main.post { refreshRoute() } }) { key ->
    ready && !destroyed && (claim(key) || (MediaButtonInterceptor.recording &&
      (key.keyCode == KeyEvent.KEYCODE_MEDIA_NEXT || key.keyCode == KeyEvent.KEYCODE_MEDIA_PREVIOUS)))
  }

  override fun definition() = ModuleDefinition {
    Name("T3MediaButtons")
    Events("onButton", "onSpeechCommand")
    OnCreate { RecordingAudio.onActive = recordingChanged }
    OnActivityEntersForeground { main.post { if (ready) refreshRoute() } }
    OnDestroy {
      destroyed = true
      listener.destroy()
      reservations.forEach { RecordingAudio.cancel(it) }
      reservations.clear()
      if (RecordingAudio.onActive === recordingChanged) RecordingAudio.onActive = null
      recording = false
      closeSpeech()
      release()
    }

    Function("reserveRecording") { id: String, handsFree: Boolean ->
      val context = appContext.reactContext ?: return@Function
      reservations.add(id)
      RecordingAudio.reserve(id, context.getSystemService(android.content.Context.AUDIO_SERVICE) as AudioManager, handsFree)
    }
    Function("cancelReservation") { id: String ->
      reservations.remove(id)
      RecordingAudio.cancel(id)
    }

    AsyncFunction("beginSpeech") { owner: String, duck: Boolean ->
      val context = appContext.reactContext ?: return@AsyncFunction false
      closeSpeech()
      val manager = context.getSystemService(android.content.Context.AUDIO_SERVICE) as AudioManager
      if (manager.mode == AudioManager.MODE_IN_CALL) return@AsyncFunction false
      val release = SpeechAudioRequest.acquire(manager, duck) { change ->
        if (speechOwner == owner) {
          if (change == AudioManager.AUDIOFOCUS_GAIN) command("gain")
          else if (change == AudioManager.AUDIOFOCUS_LOSS) command("pause")
          else command("interrupt")
        }
      } ?: return@AsyncFunction false
      releaseSpeech = release
      speechOwner = owner
      openSession(context)
      MediaButtonInterceptor.navigation = speechKeys
      cancelDeadline = SpeechAudioRequest.after(3000) { command("pause"); closeSpeech() }
      true
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("speechState") { owner: String, playing: Boolean, previous: Boolean, next: Boolean ->
      if (speechOwner == owner) {
        if (playing) {
          cancelDeadline?.invoke()
          cancelDeadline = null
        }
        var actions = PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY
        if (previous) actions = actions or PlaybackState.ACTION_SKIP_TO_PREVIOUS
        if (next) actions = actions or PlaybackState.ACTION_SKIP_TO_NEXT
        session?.setPlaybackState(PlaybackState.Builder().setActions(actions)
          .setState(if (playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_BUFFERING,
            PlaybackState.PLAYBACK_POSITION_UNKNOWN, if (playing) 1f else 0f).build())
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("endSpeech") { owner: String ->
      if (speechOwner == owner) closeSpeech()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("buttonRoute") {
      val context = appContext.reactContext ?: return@AsyncFunction "basic"
      RecordPresses.route(true, listener.available(context), SharedPhoneService.connected())
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("listen") { keyCodes: List<Int>, recordingReady: Boolean ->
      val context = appContext.reactContext ?: return@AsyncFunction false
      claimed = keyCodes.toSet()
      MediaButtonInterceptor.handler = claim
      ready = recordingReady
      refreshRoute()
      if (session == null) {
        openSession(context)
        if (keyCodes.size > 4 || !(context.getSystemService(android.content.Context.AUDIO_SERVICE) as AudioManager).isMusicActive) MediaButtonTone.SILENCE.play()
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

  private fun refreshRoute() {
    if (destroyed) return
    val context = appContext.reactContext ?: return
    if (!ready) listener.stop()
    // Remember the fallback assignment even before the accessibility service connects.
    val route = RecordPresses.route(ready, ready && listener.start(context.applicationContext), true)
    SharedPhoneService.recordButton(if (route == "screen") claimed else emptySet(), emit)
  }

  private var speechOwner: String? = null
  private var releaseSpeech: (() -> Unit)? = null
  private var cancelDeadline: (() -> Unit)? = null
  private fun command(action: String) {
    val owner = speechOwner ?: return
    sendEvent("onSpeechCommand", mapOf("owner" to owner, "action" to action))
  }
  private val speechKeys: (KeyEvent) -> Boolean = { key ->
    val direction = when (key.keyCode) {
      KeyEvent.KEYCODE_MEDIA_NEXT -> "next"
      KeyEvent.KEYCODE_MEDIA_PREVIOUS -> "previous"
      else -> null
    }
    if (direction != null && key.action == KeyEvent.ACTION_DOWN && key.repeatCount == 0) command(direction)
    direction != null
  }

  private fun openSession(context: android.content.Context) {
    if (session != null) return
    session = MediaSession(context, "T3MediaButtons").apply {
      setCallback(object : MediaSession.Callback() {
        override fun onMediaButtonEvent(intent: Intent) =
          MediaButtonInterceptor.intercept(intent) || super.onMediaButtonEvent(intent)
        override fun onSkipToPrevious() = command("previous")
        override fun onSkipToNext() = command("next")
        override fun onPause() = command("pause")
        override fun onPlay() = command("play")
      })
      isActive = true
    }
  }

  private fun closeSpeech() {
    if (MediaButtonInterceptor.navigation === speechKeys) MediaButtonInterceptor.navigation = null
    speechOwner = null
    cancelDeadline?.invoke()
    cancelDeadline = null
    releaseSpeech?.invoke()
    releaseSpeech = null
    if (!recording) session?.setPlaybackState(null)
    if (claimed.isEmpty()) release()
  }

  private fun release() {
    ready = false
    listener.stop()
    if (MediaButtonInterceptor.handler === claim) {
      MediaButtonInterceptor.handler = null
      SharedPhoneService.recordButton(emptySet(), emit)
    }
    claimed = emptySet()
    if (speechOwner != null || recording) return
    session?.release()
    session = null
  }
}
