  var readAloudRevision: Int? = null
  var readAloudRequested = false
  var selection = 0
  private var automatic = false
  private val manager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  var duckMusic = true
  private var selected = false
  private var controlsEnabled = false
  var allowed: () -> Boolean = { true }
  private val speechFocus = ReadAloudFocus(
    request = { notify ->
      if (!allowed() || manager.mode == AudioManager.MODE_IN_CALL || manager.mode == AudioManager.MODE_IN_COMMUNICATION) null
      else SpeechAudioRequest.acquire(manager, duckMusic) { change ->
        when (change) {
          AudioManager.AUDIOFOCUS_GAIN -> notify(ReadAloudFocus.Change.GAIN)
          AudioManager.AUDIOFOCUS_LOSS -> notify(ReadAloudFocus.Change.LOST)
          else -> notify(ReadAloudFocus.Change.INTERRUPTED)
        }
      }
    },
    schedule = SpeechAudioRequest::after,
    play = { ref.play() },
    pause = { if (ref.playWhenReady) ref.pause() },
    blocked = { blockSpeech() },
    trace = { state ->
      updateSpeechSession(state)
      emit("readAloudStatus", mapOf("kind" to "focus", "focus" to state, "revision" to readAloudRevision))
    }
  )

  private var restoreLockScreen: Boolean? = null

  fun configureLockScreen(active: Boolean, metadata: Metadata?, options: AudioLockScreenOptions?) {
    if (active && MediaButtonInterceptor.keepMusicTarget) {
      this.metadata = metadata
      lockScreenOptions = options
      restoreLockScreen = true
    } else {
      restoreLockScreen = null
      setActiveForLockScreen(active, metadata, options)
    }
  }

  private fun updateSpeechSession(state: String) {
    if (state == "released" && MediaButtonInterceptor.speechNavigation === navigation) {
      MediaButtonInterceptor.speechNavigation = null
    }
    if (state == "granted") {
      if (MediaButtonInterceptor.keepMusicTarget) {
        if (MediaButtonInterceptor.systemListener) MediaButtonInterceptor.speechNavigation = navigation
        return
      }
      val lockScreen = restoreLockScreen ?: return
      restoreLockScreen = null
      if (lockScreen) setActiveForLockScreen(true, metadata, lockScreenOptions)
      else assignBasicMediaSession()
    } else if (state == "released" && (MediaButtonInterceptor.systemListener || MediaButtonInterceptor.keepMusicTarget) &&
      restoreLockScreen == null && (readAloudRequested || !selected || !controlsEnabled)) {
      // An idle Media3 session can still receive the music player's skip buttons.
      restoreLockScreen = isActiveForLockScreen
      serviceConnection.playbackServiceBinder?.service?.unregisterReadAloud(this)
      isActiveForLockScreen = false
      session?.release()
      session = null
    }
  }

  fun blockSpeech() {
    readAloudRequested = false
    speechFocus.stop()
    sendReadAloudIntent()
  }

  fun armSpeech(requested: Boolean) {
    selected = false
    readAloudRequested = requested
    if (requested) speechFocus.update(false, false) else speechFocus.stop()
    if (!speechFocus.held) updateSpeechSession("released")
  }

  fun selectSpeech() {
    selected = ref.mediaItemCount > 0
    updateSpeech()
  }

  fun updateSpeech() {
    if (readAloudRevision == null) return
    if (ref.playerError != null || !readAloudRequested) {
      speechFocus.stop()
      return
    }
    if (ref.playbackState == Player.STATE_ENDED) selected = false
    if (selected && !allowed()) {
      blockSpeech()
      return
    }
    speechFocus.update(selected && ref.mediaItemCount > 0 && ref.playbackState == Player.STATE_READY, ref.isPlaying)
  }

  private val readAloudListener = object : Player.Listener {
    override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
      if (readAloudRevision != null && reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY) blockSpeech()
    }

    override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
      automatic = reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO
    }

    override fun onEvents(player: Player, events: Player.Events) {
      if (readAloudRevision != null) {
        updateSpeech()
        emit("readAloudStatus", mapOf(
          "kind" to "state",
          "selection" to selection,
          "automatic" to automatic,
          "revision" to readAloudRevision,
          "uri" to sources.getOrNull(currentTrackIndex)?.uri,
          "ended" to (ref.playbackState == Player.STATE_ENDED),
          "playing" to ref.isPlaying,
          "failed" to (ref.playerError != null)
        ))
        automatic = false
      }
    }
  }

  private var previousAvailable = false
  private var nextAvailable = false
  private var operation = 0
  private val commandListeners = mutableSetOf<Player.Listener>()
  private val navigation: (KeyEvent) -> Boolean = { key ->
    val direction = when (key.keyCode) {
      KeyEvent.KEYCODE_MEDIA_NEXT -> 1
      KeyEvent.KEYCODE_MEDIA_PREVIOUS -> -1
      else -> 0
    }
    if (direction != 0 && key.action == KeyEvent.ACTION_DOWN && key.repeatCount == 0 &&
      (ref.isPlaying || speechFocus.held || !manager.isMusicActive)) {
      navigate(direction, "key")
    }
    direction != 0
  }

  fun updateNavigation(previous: Boolean, next: Boolean, active: Boolean) {
    controlsEnabled = active
    if (!active && !speechFocus.held) updateSpeechSession("released")
    if (active) MediaButtonInterceptor.navigation = navigation
    else if (MediaButtonInterceptor.navigation === navigation) MediaButtonInterceptor.navigation = null
    if (previousAvailable == previous && nextAvailable == next) return
    previousAvailable = previous
    nextAvailable = next
    val commands = readAloudSessionPlayer(ref).availableCommands
    commandListeners.toList().forEach { it.onAvailableCommandsChanged(commands) }
    serviceConnection.playbackServiceBinder?.service?.refreshNavigation(this)
  }

  private fun navigate(direction: Int, command: String) {
    val revision = readAloudRevision ?: return
    if (if (direction < 0) !previousAvailable else !nextAvailable) return
    emit("readAloudStatus", mapOf(
      "kind" to "navigation", "revision" to revision, "command" to command,
      "operation" to ++operation, "direction" to direction
    ))
  }

  fun readAloudSessionPlayer(player: Player): Player = object : ForwardingPlayer(player) {
    override fun addListener(listener: Player.Listener) {
      super.addListener(listener)
      commandListeners.add(listener)
    }
    override fun removeListener(listener: Player.Listener) {
      commandListeners.remove(listener)
      super.removeListener(listener)
    }
    override fun getAvailableCommands(): Player.Commands {
      if (readAloudRevision == null) return super.getAvailableCommands()
      return super.getAvailableCommands().buildUpon().apply {
        for (command in listOf(Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)) {
          if (previousAvailable) add(command) else remove(command)
        }
        for (command in listOf(Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)) {
          if (nextAvailable) add(command) else remove(command)
        }
      }.build()
    }
    override fun isCommandAvailable(command: Int) = availableCommands.contains(command)
    override fun seekToPrevious() = if (readAloudRevision == null) super.seekToPrevious() else navigate(-1, "controller")
    override fun seekToPreviousMediaItem() = if (readAloudRevision == null) super.seekToPreviousMediaItem() else navigate(-1, "controller")
    override fun seekToNext() = if (readAloudRevision == null) super.seekToNext() else navigate(1, "controller")
    override fun seekToNextMediaItem() = if (readAloudRevision == null) super.seekToNextMediaItem() else navigate(1, "controller")

    override fun pause() {
      if (readAloudRevision == null) {
        super.pause()
      } else {
        isPaused = false
        blockSpeech()
      }
    }

    override fun play() = requestReadAloudPlay()

    override fun setPlayWhenReady(playWhenReady: Boolean) {
      if (readAloudRevision == null) super.setPlayWhenReady(playWhenReady)
      else if (playWhenReady) play() else pause()
    }
  }

  fun requestReadAloudPlay() {
    if (readAloudRevision != null && !controlsEnabled) return
    if (readAloudRevision != null) readAloudRequested = true
    requestPlay()
    sendReadAloudIntent()
  }

  fun sendReadAloudIntent() {
    val revision = readAloudRevision ?: return
    emit("readAloudStatus", mapOf(
      "kind" to "intent",
      "revision" to revision,
      "requested" to readAloudRequested
    ))
  }

  fun detachReadAloud() {
    speechFocus.stop()
    updateNavigation(false, false, false)
    readAloudRevision = null
    ref.removeListener(readAloudListener)
    serviceConnection.playbackServiceBinder?.service?.unregisterReadAloud(this)
    isActiveForLockScreen = false
    serviceConnection.release()
    clear()
  }
