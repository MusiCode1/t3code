package expo.modules.t3voiceoverlay

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Process
import com.facebook.react.modules.network.OkHttpClientProvider
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

private const val CAPTURE_RATE_HZ = 16_000
private const val PLAYBACK_RATE_HZ = 24_000
// 40 ms of 16 kHz mono PCM16 = 640 samples = 1280 bytes.
private const val CAPTURE_FRAME_BYTES = 1_280
private const val MAX_PLAYBACK_FRAMES = 150
private const val MAX_SEND_QUEUE_BYTES = 64L * 1024
private const val CONNECT_TIMEOUT_MS = 15_000L

// fork(gateway-auth): reuse the app OkHttp provider so client certificates and Access cookies apply.
private val voiceWsClient by lazy {
  OkHttpClientProvider.createClient().newBuilder()
    .connectTimeout(CONNECT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
    .writeTimeout(CONNECT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
    .readTimeout(0, TimeUnit.MILLISECONDS)
    .followRedirects(false)
    .followSslRedirects(false)
    .build()
}

/**
 * Full-duplex PCM voice engine for one call: captures 16 kHz mono PCM16 over WebSocket, plays
 * 24 kHz mono PCM16 with instant flush on server `"clear"` barge-in events, and manages Android
 * communication routing (Bluetooth HFP/BLE Audio and speakerphone) with hardware AEC.
 */
internal class PcmVoiceCallEngine(
  context: Context,
  val callId: String,
  private val url: String,
  private val onState: (state: String, detail: String?) -> Unit,
) {
  private val stopped = AtomicBoolean(false)
  private val readyReported = AtomicBoolean(false)

  @Volatile private var muted = false

  @Volatile private var webSocket: WebSocket? = null

  private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private val playbackQueue = ArrayBlockingQueue<ByteArray>(MAX_PLAYBACK_FRAMES)
  private val trackLock = Any()

  private var previousAudioMode: Int = AudioManager.MODE_NORMAL
  private var previousSpeakerphone: Boolean = false
  private var focusRequest: AudioFocusRequest? = null
  private var deviceCallback: AudioDeviceCallback? = null
  private var audioRecord: AudioRecord? = null
  private var audioTrack: AudioTrack? = null
  private var echoCanceler: AcousticEchoCanceler? = null
  private var noiseSuppressor: NoiseSuppressor? = null
  private var captureThread: Thread? = null
  private var playbackThread: Thread? = null

  fun setMuted(value: Boolean) {
    muted = value
  }

  fun start(): Boolean {
    if (stopped.get()) return false
    return runCatching {
      configureAudioRouting()
      val record = openAudioRecord() ?: return false
      audioRecord = record
      attachAudioEffects(record.audioSessionId)
      val track = openAudioTrack(record.audioSessionId) ?: return false
      audioTrack = track
      connectWebSocket(record, track)
      true
    }.getOrElse { error ->
      stopWithState("error", error.message ?: "start-failed")
      false
    }
  }

  @SuppressLint("MissingPermission")
  private fun openAudioRecord(): AudioRecord? {
    val minRecBuf = AudioRecord.getMinBufferSize(
      CAPTURE_RATE_HZ,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
    )
    if (minRecBuf <= 0) {
      stopWithState("error", "AudioRecord unsupported")
      return null
    }
    val record = AudioRecord(
      MediaRecorder.AudioSource.VOICE_COMMUNICATION,
      CAPTURE_RATE_HZ,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
      maxOf(minRecBuf * 2, CAPTURE_FRAME_BYTES * 8),
    )
    if (record.state != AudioRecord.STATE_INITIALIZED) {
      record.release()
      stopWithState("error", "AudioRecord failed to initialize")
      return null
    }
    return record
  }

  private fun attachAudioEffects(sessionId: Int) {
    if (AcousticEchoCanceler.isAvailable()) {
      echoCanceler = runCatching {
        AcousticEchoCanceler.create(sessionId)?.apply { enabled = true }
      }.getOrNull()
    }
    if (NoiseSuppressor.isAvailable()) {
      noiseSuppressor = runCatching {
        NoiseSuppressor.create(sessionId)?.apply { enabled = true }
      }.getOrNull()
    }
  }

  private fun openAudioTrack(sessionId: Int): AudioTrack? {
    val minPlayBuf = AudioTrack.getMinBufferSize(
      PLAYBACK_RATE_HZ,
      AudioFormat.CHANNEL_OUT_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
    )
    val trackAttrs = AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
      .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
      .build()
    val trackFormat = AudioFormat.Builder()
      .setSampleRate(PLAYBACK_RATE_HZ)
      .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
      .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
      .build()
    val track = AudioTrack.Builder()
      .setAudioAttributes(trackAttrs)
      .setAudioFormat(trackFormat)
      .setBufferSizeInBytes(maxOf(minPlayBuf * 2, 19_200))
      .setTransferMode(AudioTrack.MODE_STREAM)
      .setSessionId(sessionId)
      .build()
    if (track.state != AudioTrack.STATE_INITIALIZED) {
      track.release()
      stopWithState("error", "AudioTrack failed to initialize")
      return null
    }
    return track
  }

  private fun connectWebSocket(record: AudioRecord, track: AudioTrack) {
    val request = Request.Builder().url(url).build()
    webSocket = voiceWsClient.newWebSocket(
      request,
      object : WebSocketListener() {
        override fun onMessage(ws: WebSocket, text: String) {
          if (stopped.get()) return
          when {
            text.contains("\"ready\"") -> {
              if (readyReported.compareAndSet(false, true)) {
                startAudioLoops(record, track, ws)
                onState("connected", null)
              }
            }
            text.contains("\"clear\"") -> clearPlayback()
          }
        }

        override fun onMessage(ws: WebSocket, bytes: ByteString) {
          if (stopped.get() || bytes.size == 0) return
          val pcm = bytes.toByteArray()
          while (!playbackQueue.offer(pcm)) {
            playbackQueue.poll()
          }
        }

        override fun onClosing(ws: WebSocket, code: Int, reason: String) {
          ws.close(code, reason)
        }

        override fun onClosed(ws: WebSocket, code: Int, reason: String) {
          stopWithState(if (code == 1000) "closed" else "error", reason.ifEmpty { "code=$code" })
        }

        override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) {
          stopWithState("error", t.message ?: response?.code?.let { "http=$it" } ?: "socket")
        }
      },
    )
  }

  private fun startAudioLoops(record: AudioRecord, track: AudioTrack, ws: WebSocket) {
    if (stopped.get()) return
    playbackThread = Thread({
      Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
      runCatching { synchronized(trackLock) { if (!stopped.get()) track.play() } }
      while (!stopped.get()) {
        val chunk = try {
          playbackQueue.poll(100, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
          break
        } ?: continue
        if (stopped.get()) break
        synchronized(trackLock) {
          if (!stopped.get()) {
            runCatching { track.write(chunk, 0, chunk.size, AudioTrack.WRITE_BLOCKING) }
          }
        }
      }
    }, "t3-pcm-voice-play").apply {
      isDaemon = true
      start()
    }

    captureThread = Thread({
      Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
      val frame = ByteArray(CAPTURE_FRAME_BYTES)
      val silence = ByteArray(CAPTURE_FRAME_BYTES)
      runCatching { record.startRecording() }
      while (!stopped.get()) {
        var offset = 0
        while (offset < CAPTURE_FRAME_BYTES && !stopped.get()) {
          val read = record.read(frame, offset, CAPTURE_FRAME_BYTES - offset)
          if (read <= 0) {
            if (!stopped.get()) Thread.sleep(10)
            break
          }
          offset += read
        }
        if (stopped.get() || offset < CAPTURE_FRAME_BYTES) continue
        if (ws.queueSize() < MAX_SEND_QUEUE_BYTES) {
          val payload = if (muted) silence else frame
          ws.send(payload.toByteString(0, CAPTURE_FRAME_BYTES))
        }
      }
    }, "t3-pcm-voice-rec").apply {
      isDaemon = true
      start()
    }
  }

  private fun clearPlayback() {
    playbackQueue.clear()
    val track = audioTrack ?: return
    synchronized(trackLock) {
      if (stopped.get()) return
      runCatching {
        track.pause()
        track.flush()
        track.play()
      }
    }
  }

  private fun configureAudioRouting() {
    previousAudioMode = audioManager.mode
    @Suppress("DEPRECATION")
    previousSpeakerphone = audioManager.isSpeakerphoneOn

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val attrs = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()
      val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(attrs)
        .setAcceptsDelayedFocusGain(false)
        .setOnAudioFocusChangeListener {}
        .build()
      focusRequest = request
      audioManager.requestAudioFocus(request)
    }

    audioManager.mode = AudioManager.MODE_IN_COMMUNICATION
    selectBestCommunicationDevice()

    val callback = object : AudioDeviceCallback() {
      override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) {
        if (!stopped.get()) selectBestCommunicationDevice()
      }

      override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) {
        if (!stopped.get()) selectBestCommunicationDevice()
      }
    }
    deviceCallback = callback
    audioManager.registerAudioDeviceCallback(callback, Handler(Looper.getMainLooper()))
  }

  private fun selectBestCommunicationDevice() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      val devices = audioManager.availableCommunicationDevices
      val priority = intArrayOf(
        AudioDeviceInfo.TYPE_BLE_HEADSET,
        AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
        AudioDeviceInfo.TYPE_WIRED_HEADSET,
        AudioDeviceInfo.TYPE_USB_HEADSET,
        AudioDeviceInfo.TYPE_BUILTIN_SPEAKER,
      )
      for (type in priority) {
        val match = devices.firstOrNull { it.type == type }
        if (match != null) {
          runCatching { audioManager.setCommunicationDevice(match) }
          return
        }
      }
    } else {
      @Suppress("DEPRECATION")
      audioManager.isSpeakerphoneOn = true
    }
  }

  private fun restoreAudioRouting() {
    deviceCallback?.let { runCatching { audioManager.unregisterAudioDeviceCallback(it) } }
    deviceCallback = null
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      runCatching { audioManager.clearCommunicationDevice() }
    } else {
      @Suppress("DEPRECATION")
      audioManager.isSpeakerphoneOn = previousSpeakerphone
    }
    runCatching { audioManager.mode = previousAudioMode }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      focusRequest?.let { runCatching { audioManager.abandonAudioFocusRequest(it) } }
      focusRequest = null
    }
  }

  private fun stopWithState(state: String, detail: String?) {
    if (!stopped.compareAndSet(false, true)) return
    teardown()
    onState(state, detail)
  }

  fun stop() {
    if (!stopped.compareAndSet(false, true)) return
    teardown()
  }

  private fun teardown() {
    playbackQueue.clear()
    webSocket?.let {
      runCatching { it.close(1000, "Call stopped") }
      runCatching { it.cancel() }
    }
    webSocket = null

    captureThread?.interrupt()
    playbackThread?.interrupt()
    audioRecord?.let { runCatching { it.stop() } }
    synchronized(trackLock) {
      audioTrack?.let {
        runCatching { it.pause() }
        runCatching { it.flush() }
        runCatching { it.stop() }
      }
    }
    runCatching { captureThread?.join(500) }
    runCatching { playbackThread?.join(500) }
    captureThread = null
    playbackThread = null

    echoCanceler?.let { runCatching { it.release() } }
    echoCanceler = null
    noiseSuppressor?.let { runCatching { it.release() } }
    noiseSuppressor = null
    audioRecord?.let { runCatching { it.release() } }
    audioRecord = null
    synchronized(trackLock) {
      audioTrack?.let { runCatching { it.release() } }
      audioTrack = null
    }
    restoreAudioRouting()
  }
}
