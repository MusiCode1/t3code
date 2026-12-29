package expo.modules.audio

/** One request per audible burst. A callback only owns the request that installed it. */
internal class ReadAloudFocus(
  private val request: ((Change) -> Unit) -> (() -> Unit)?,
  private val schedule: (Long, () -> Unit) -> (() -> Unit),
  private val play: () -> Unit,
  private val pause: () -> Unit,
  private val blocked: () -> Unit,
  private val trace: (String) -> Unit = {}
) {
  enum class Change { GAIN, INTERRUPTED, LOST }
  private var release: (() -> Unit)? = null
  private var cancel: (() -> Unit)? = null
  private var generation = 0
  private var interrupted = false
  private var ready = false
  private var started = false
  val held get() = release != null

  fun stop() {
    generation++
    ready = false
    started = false
    interrupted = false
    cancel?.invoke()
    cancel = null
    val previous = release
    release = null
    pause()
    if (previous != null) try { trace("released") } finally { previous() }
  }

  fun update(canPlay: Boolean, playing: Boolean) {
    ready = canPlay
    if (!canPlay) {
      started = false
      pause()
      if (interrupted) stop()
      else if (held && cancel == null) {
        trace("gap")
        cancel = schedule(400) { stop() }
      }
      return
    }
    if (interrupted) return
    if (playing && held) {
      cancel?.invoke()
      cancel = null
      return
    }
    if (started) {
      if (cancel == null) cancel = schedule(400) { stop(); blocked() }
      return
    }
    if (!held) {
      val token = ++generation
      release = request { change ->
        if (token == generation && held) when (change) {
          Change.LOST -> {
            trace("lost")
            stop()
            blocked()
          }
          Change.INTERRUPTED -> {
            if (!ready) stop()
            else {
              trace("interrupted")
              interrupted = true
              started = false
              cancel?.invoke()
              cancel = null
              pause()
            }
          }
          Change.GAIN -> if (interrupted && ready) {
            interrupted = false
            update(true, false)
          }
        }
      }
      if (!held) {
        trace("denied")
        stop()
        blocked()
        return
      }
      trace("granted")
    }
    cancel?.invoke()
    started = true
    cancel = schedule(400) { stop(); blocked() }
    play()
  }
}

/** A pending request moves to the microphone without another focus change. */
class RecordingHandoff {
  private var pending: Pair<String, RecordingRequest>? = null

  @Synchronized fun reserve(id: String, request: () -> RecordingRequest) {
    if (pending == null) pending = id to request()
  }

  @Synchronized fun cancel(id: String) {
    val current = pending ?: return
    if (current.first != id) return
    pending = null
    current.second.close()
  }

  @Synchronized fun take(request: () -> RecordingRequest): RecordingRequest {
    val current = pending
    pending = null
    return current?.second ?: request()
  }
}

class RecordingRequest(val handsFree: Boolean = false, acquire: (() -> Unit) -> (() -> Unit)?) {
  private var release: (() -> Unit)? = null
  private var closed = false
  val held get() = synchronized(this) { release != null }

  init {
    val acquired = acquire { close() }
    synchronized(this) { if (closed) acquired?.invoke() else release = acquired }
  }

  @Synchronized fun close() {
    if (closed) return
    closed = true
    val previous = release
    release = null
    previous?.invoke()
  }
}

class VoiceMessageFocus(
  private val acquire: () -> RecordingRequest,
  private val activate: () -> (() -> Unit)
) {
  // The recorder keeps running if another player takes audio focus.
  private var deactivate: (() -> Unit)? = null
  private var request: RecordingRequest? = null
  val held get() = synchronized(this) { request?.held == true }
  val handsFree get() = synchronized(this) { request?.handsFree == true }

  @Synchronized fun start(record: () -> Unit) {
    if (request != null) return
    val current = acquire()
    request = current
    try {
      record()
      if (request === current) deactivate = activate()
    } catch (error: Throwable) {
      close()
      throw error
    }
  }

  @Synchronized fun close() {
    val previous = request
    request = null
    val stop = deactivate
    deactivate = null
    try { stop?.invoke() } finally { previous?.close() }
  }
}
