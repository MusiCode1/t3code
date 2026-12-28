package expo.modules.t3mediabuttons

import expo.modules.t3voiceoverlay.MediaButtonTone
import expo.modules.t3voiceoverlay.MediaKeyListener
import android.os.SystemClock
import android.os.Handler
import android.os.Looper
import expo.modules.audio.RecordingAudio
import expo.modules.t3voiceoverlay.AssistantTake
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
    if (claimed.isNotEmpty()) refreshRoute()
    if (active && !listener.active && !MediaButtonInterceptor.keepMusicTarget) {
      val context = appContext.reactContext ?: return
      openSession(context)
      session?.setPlaybackState(PlaybackState.Builder()
        .setActions(PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_PAUSE)
        .setState(PlaybackState.STATE_PLAYING, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1f).build())
      // Android selects a recently playing UID for AVRCP. A single short track marks the handoff.
      MediaButtonTone.SILENCE.play()
    } else if (speechOwner == null) {
      session?.setPlaybackState(null)
      releaseIdleSession()
    }
  }

  private var session: MediaSession? = null
  @Volatile private var claimed = emptySet<Int>()
  @Volatile private var ready = false
  @Volatile private var transitioning = false
  private val emit: (KeyEvent) -> Boolean = emit@{ key ->
    if (!RecordPresses.fresh(SystemClock.uptimeMillis(), key.eventTime)) return@emit false
    val code = key.keyCode
    val at = key.eventTime.toDouble()
    main.post {
      if (!destroyed && code in claimed && !AssistantTake.finish()) sendEvent("onButton", mapOf("keyCode" to code, "at" to at))
    }
    true
  }
  private fun handlePress(key: KeyEvent, system: Boolean): Boolean {
    val down = key.action == KeyEvent.ACTION_DOWN
    if (destroyed || (!down && key.action != KeyEvent.ACTION_UP)) return false
    val assigned = key.keyCode in claimed
    val arrow = key.keyCode == KeyEvent.KEYCODE_MEDIA_NEXT || key.keyCode == KeyEvent.KEYCODE_MEDIA_PREVIOUS
    val recording = MediaButtonInterceptor.recording
    if (!assigned && arrow && recording) return true
    val navigate = MediaButtonInterceptor.speechNavigation
    if (system && !assigned && arrow && navigate != null) {
      if (down && key.repeatCount == 0) {
        val copy = KeyEvent(key)
        main.post {
          if (navigate === MediaButtonInterceptor.speechNavigation &&
            RecordPresses.fresh(SystemClock.uptimeMillis(), copy.eventTime)) navigate(copy)
        }
      }
      return true
    }
    if (!system && !ready && !transitioning && !recording) {
      // Button learning and live mute are session-only.
      if (assigned && down && key.repeatCount == 0) emit(key)
      return assigned
    }
    val fresh = RecordPresses.fresh(SystemClock.uptimeMillis(), key.eventTime)
    val result = SharedPhoneService.presses.decide(key.deviceId, key.keyCode, key.downTime,
      down, key.repeatCount, assigned = fresh && assigned && (ready || transitioning || recording),
      accessibility = false, fire = !transitioning)
    if (result == RecordPresses.Decision.FIRE) emit(key)
    if (!down && system && !ready && !transitioning) main.post { refreshRoute() }
    return result != RecordPresses.Decision.PASS
  }

  private val claim: (KeyEvent) -> Boolean = { handlePress(it, false) }
  private val listener = MediaKeyListener({ main.post { refreshRoute() } }) { handlePress(it, true) }
  private val finishPress = Runnable {
    SharedPhoneService.presses.clearListener()
    listener.stop()
    MediaButtonInterceptor.systemListener = false
  }

  override fun definition() = ModuleDefinition {
    Name("T3MediaButtons")
    Events("onButton", "onSpeechCommand")
    OnCreate { RecordingAudio.onActive = recordingChanged }
    OnActivityEntersForeground { main.post { if (ready) refreshRoute() } }
    OnDestroy {
      destroyed = true
      main.removeCallbacks(finishPress)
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

    Function("freshPress") { at: Double ->
      RecordPresses.fresh(SystemClock.uptimeMillis(), at.toLong())
    }

    AsyncFunction("buttonRoute") {
      val context = appContext.reactContext ?: return@AsyncFunction "basic"
      RecordPresses.route(true, listener.available(context), SharedPhoneService.connected())
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("listen") { keyCodes: List<Int>, recordingReady: Boolean, busy: Boolean ->
      val context = appContext.reactContext ?: return@AsyncFunction false
      claimed = keyCodes.toSet()
      MediaButtonInterceptor.handler = claim
      transitioning = busy
      ready = recordingReady
      refreshRoute()
      if (session == null && !listener.active && !MediaButtonInterceptor.keepMusicTarget) {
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
    val listen = claimed.isNotEmpty() && (ready || transitioning || MediaButtonInterceptor.recording)
    if (listen) {
      MediaKeyListener.releaseEarly()
      main.removeCallbacks(finishPress)
    } else stopAfterUp()
    // Remember the fallback assignment even before the accessibility service connects.
    val route = RecordPresses.route(listen, listen && listener.start(context.applicationContext), true)
    MediaButtonInterceptor.systemListener = listener.active
    // A recorder temporarily pauses music. Keep the route until the assignment ends.
    MediaButtonInterceptor.keepMusicTarget = android.os.Build.VERSION.SDK_INT >= 37 && listen &&
      (listener.active || SharedPhoneService.connected()) &&
      (MediaButtonInterceptor.keepMusicTarget ||
        (context.getSystemService(android.content.Context.AUDIO_SERVICE) as AudioManager).isMusicActive)
    if (listener.active || MediaButtonInterceptor.keepMusicTarget) releaseIdleSession()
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
    releaseIdleSession()
  }

  private fun stopAfterUp() {
    if (!destroyed && listener.active && SharedPhoneService.presses.listenerPending) {
      // A disconnected remote may never deliver UP.
      main.removeCallbacks(finishPress)
      main.postDelayed(finishPress, 10000)
    } else {
      main.removeCallbacks(finishPress)
      finishPress.run()
    }
  }

  private fun releaseIdleSession() {
    if (speechOwner != null) return
    if (!listener.active && !MediaButtonInterceptor.keepMusicTarget && (recording || claimed.isNotEmpty())) return
    session?.release()
    session = null
  }

  private fun release() {
    ready = false
    transitioning = false
    stopAfterUp()
    if (MediaButtonInterceptor.handler === claim) {
      MediaButtonInterceptor.handler = null
      SharedPhoneService.recordButton(emptySet(), emit)
    }
    MediaButtonInterceptor.keepMusicTarget = false
    claimed = emptySet()
    releaseIdleSession()
  }
}
