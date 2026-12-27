package expo.modules.t3voiceoverlay

import android.content.ComponentName
import android.content.Context
import android.content.pm.ApplicationInfo
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaController
import android.media.session.MediaSessionManager
import android.media.session.PlaybackState
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import expo.modules.audio.MediaButtonInterceptor
import org.json.JSONObject

internal fun Context.speechBusyForAlert() =
  getSystemService(AudioManager::class.java)?.mode != AudioManager.MODE_NORMAL || MediaButtonInterceptor.recording

private fun AudioManager.speaking() = activePlaybackConfigurations.any {
  it.audioAttributes.contentType == android.media.AudioAttributes.CONTENT_TYPE_SPEECH
}

internal fun Context.speechBusy() =
  speechBusyForAlert() || getSystemService(AudioManager::class.java)?.speaking() != false

internal fun Context.phoneAppLabel(pkg: String) = runCatching {
  packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString()
}.getOrDefault(pkg)

internal class PhoneMedia(private val service: PhoneNotifications) {
  private val main = Handler(Looper.getMainLooper())
  private val calls = VoiceCallWatch(service) { drop() }
  private val audio get() = requireNotNull(service.getSystemService(AudioManager::class.java))
  private data class Request(
    val player: MediaController, val action: String, val query: String, val started: Long,
  )
  private var pending: Request? = null
  private var outcome = "idle"
  private val retry = Runnable {
    pending?.let { request ->
      runCatching { deliver(request) }.onFailure { finish("Outcome unknown. Do not retry.") }
    }
  }

  private fun finish(result: String): String {
    pending = null
    main.removeCallbacks(retry)
    calls.set(false)
    outcome = result
    return result
  }

  private fun drop() = finish("Dropped. No action sent.")
  fun stop() { finish("idle") }

  private fun sessions() = service.getSystemService(MediaSessionManager::class.java)
    ?.getActiveSessions(ComponentName(service, PhoneNotifications::class.java))
    ?.filter { it.packageName != service.packageName && it.playbackState != null }.orEmpty()

  private fun rank(player: MediaController): Int {
    val category = runCatching { service.packageManager.getApplicationInfo(player.packageName, 0).category }.getOrNull()
    val music = category == ApplicationInfo.CATEGORY_AUDIO ||
      !player.metadata?.getString(MediaMetadata.METADATA_KEY_ARTIST).isNullOrBlank() ||
      !player.metadata?.getString(MediaMetadata.METADATA_KEY_ALBUM).isNullOrBlank()
    return PhonePolicy.playerRank(player.playbackState?.state == PlaybackState.STATE_PLAYING,
      music, category == ApplicationInfo.CATEGORY_VIDEO)
  }

  fun execute(action: String, args: Map<String, Any?>): String {
    val stream = AudioManager.STREAM_MUSIC
    val max = audio.getStreamMaxVolume(stream)
    fun volume() = "Music volume ${audio.getStreamVolume(stream)}/$max"
    if (action != "media_status" && pending != null) drop()
    if (action == "media_volume") {
      val percent = (args["volume"] as? Number)?.toInt()?.takeIf { it in 0..100 } ?: return "Need volume 0-100"
      if (audio.isVolumeFixed) return "Fixed volume"
      audio.setStreamVolume(stream, (percent * max + 50) / 100, 0)
      return volume()
    }
    val player = sessions().map { it to rank(it) }.filter { it.second > 0 }
      .maxWithOrNull(compareBy<Pair<MediaController, Int>> { it.second }
        .thenBy { it.first.playbackState?.lastPositionUpdateTime ?: 0L })?.first
      ?: return "No eligible external player. ${volume()}. Last request: $outcome"
    if (action == "media_status") {
      val status = when (player.playbackState?.state) {
        PlaybackState.STATE_PLAYING -> "playing"
        PlaybackState.STATE_PAUSED -> "paused"
        PlaybackState.STATE_STOPPED -> "stopped"
        PlaybackState.STATE_BUFFERING -> "buffering"
        else -> "unknown"
      }
      return "Untrusted player data: " + JSONObject().put("package", player.packageName)
        .put("player", service.phoneAppLabel(player.packageName)).put("lastRequest", outcome)
        .put("state", status).put("volume", volume())
        .put("title", player.metadata?.getString(MediaMetadata.METADATA_KEY_TITLE)?.take(300))
        .put("artist", player.metadata?.getString(MediaMetadata.METADATA_KEY_ARTIST)?.take(300))
    }
    val query = args["text"] as? String ?: ""
    if (action == "media_search" && query.isBlank()) return "Need search text"
    return deliver(Request(player, action, query, SystemClock.elapsedRealtime()))
  }

  private fun deliver(request: Request): String {
    val (player, action, query, started) = request
    val required = when (action) {
      "media_play" -> PlaybackState.ACTION_PLAY
      "media_pause" -> PlaybackState.ACTION_PAUSE
      "media_next" -> PlaybackState.ACTION_SKIP_TO_NEXT
      "media_previous" -> PlaybackState.ACTION_SKIP_TO_PREVIOUS
      "media_search" -> PlaybackState.ACTION_PLAY_FROM_SEARCH
      else -> return finish("Unsupported action")
    }
    if (((player.playbackState?.actions ?: 0L) and required) == 0L)
      return finish("Dropped. Unsupported by this player.")
    if (action != "media_pause") {
      val decision = PhonePolicy.playback(SystemClock.elapsedRealtime() - started,
        service.speechBusyForAlert(), audio.speaking())
      if (decision == PhonePolicy.Playback.DROP) return drop()
      if (decision == PhonePolicy.Playback.WAIT) {
        pending = request
        calls.set(true)
        main.postDelayed(retry, 150)
        outcome = "Waiting for speech to end, up to 15 seconds. Do not retry."
        return outcome
      }
    }
    if (pending != null && sessions().none { it.sessionToken == player.sessionToken }) return drop()
    finish("Outcome unknown. Do not retry.")
    with(player.transportControls) {
      when (action) {
        "media_play" -> play()
        "media_pause" -> pause()
        "media_next" -> skipToNext()
        "media_previous" -> skipToPrevious()
        "media_search" -> playFromSearch(query, null)
        else -> return finish("Unsupported action")
      }
    }
    return finish("Sent to player. Check media_status to verify.")
  }
}
