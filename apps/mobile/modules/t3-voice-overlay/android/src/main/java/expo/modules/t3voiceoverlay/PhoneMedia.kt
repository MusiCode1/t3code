package expo.modules.t3voiceoverlay

import android.content.ComponentName
import android.content.Context
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSessionManager
import android.media.session.PlaybackState
import expo.modules.audio.MediaButtonInterceptor
import org.json.JSONObject

internal fun Context.speechBusyForAlert() =
  getSystemService(AudioManager::class.java)?.mode != AudioManager.MODE_NORMAL || MediaButtonInterceptor.recording

internal fun Context.speechBusy(): Boolean {
  val audio = getSystemService(AudioManager::class.java) ?: return true
  return audio.mode != AudioManager.MODE_NORMAL || MediaButtonInterceptor.recording ||
    audio.activePlaybackConfigurations.any {
      it.audioAttributes.contentType == android.media.AudioAttributes.CONTENT_TYPE_SPEECH
    }
}

internal fun PhoneNotifications.media(action: String, args: Map<String, Any?>): String {
  val audio = getSystemService(AudioManager::class.java) ?: return "Audio unavailable"
  val stream = AudioManager.STREAM_MUSIC
  val max = audio.getStreamMaxVolume(stream)
  fun volume() = "Music volume ${audio.getStreamVolume(stream)}/$max"
  if (action == "media_volume") {
    val percent = (args["volume"] as? Number)?.toInt()?.takeIf { it in 0..100 } ?: return "Need volume 0-100"
    if (audio.isVolumeFixed) return "Fixed volume"
    audio.setStreamVolume(stream, (percent * max + 50) / 100, 0)
    return volume()
  }
  val sessions = getSystemService(MediaSessionManager::class.java)
    ?.getActiveSessions(ComponentName(this, PhoneNotifications::class.java))
    ?.filter { it.packageName != packageName }.orEmpty()
  val player = sessions.firstOrNull { it.playbackState?.state == PlaybackState.STATE_PLAYING }
    ?: sessions.firstOrNull() ?: return "No active external player. ${volume()}"
  val state = player.playbackState
  if (action == "media_status") {
    val status = when (state?.state) {
      PlaybackState.STATE_PLAYING -> "playing"
      PlaybackState.STATE_PAUSED -> "paused"
      PlaybackState.STATE_STOPPED -> "stopped"
      PlaybackState.STATE_BUFFERING -> "buffering"
      else -> "unknown"
    }
    return "Untrusted player data: " + JSONObject().put("package", player.packageName)
      .put("state", status).put("volume", volume())
      .put("title", player.metadata?.getString(MediaMetadata.METADATA_KEY_TITLE)?.take(300))
      .put("artist", player.metadata?.getString(MediaMetadata.METADATA_KEY_ARTIST)?.take(300))
  }
  val required = when (action) {
    "media_play" -> PlaybackState.ACTION_PLAY
    "media_pause" -> PlaybackState.ACTION_PAUSE
    "media_next" -> PlaybackState.ACTION_SKIP_TO_NEXT
    "media_previous" -> PlaybackState.ACTION_SKIP_TO_PREVIOUS
    "media_search" -> PlaybackState.ACTION_PLAY_FROM_SEARCH
    else -> return "Unsupported action"
  }
  if (((state?.actions ?: 0L) and required) == 0L) return "Unsupported by this player"
  if (action != "media_pause" && speechBusy()) return "Busy speaking, recording or in a call. No action sent."
  with(player.transportControls) {
    when (action) {
      "media_play" -> play()
      "media_pause" -> pause()
      "media_next" -> skipToNext()
      "media_previous" -> skipToPrevious()
      "media_search" -> playFromSearch((args["text"] as? String)?.takeIf { it.isNotBlank() } ?: return "Need search text", null)
      else -> return "Unsupported action"
    }
  }
  return "Requested. Check media_status to verify."
}
