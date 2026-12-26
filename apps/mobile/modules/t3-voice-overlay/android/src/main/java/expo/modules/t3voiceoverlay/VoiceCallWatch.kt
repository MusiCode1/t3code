package expo.modules.t3voiceoverlay

import android.content.Context
import android.media.AudioManager
import android.os.Build
import expo.modules.audio.RecordingInputRoute

/** Android feeds an app silence during a call, so a recording has to stop where the speech stopped. */
internal class VoiceCallWatch(private val context: Context, private val onCall: () -> Unit) {
  private var listener: Any? = null
  private val audio get() = context.getSystemService(AudioManager::class.java)

  fun set(watching: Boolean) {
    if (Build.VERSION.SDK_INT < 31 || watching == (listener != null)) return
    if (watching) {
      val added = AudioManager.OnModeChangedListener { mode ->
        if (mode == AudioManager.MODE_IN_CALL || (mode == AudioManager.MODE_IN_COMMUNICATION && !RecordingInputRoute.routingMicrophone)) onCall()
      }
      audio?.addOnModeChangedListener(context.mainExecutor, added) ?: return
      listener = added
    } else {
      (listener as? AudioManager.OnModeChangedListener)?.let { audio?.removeOnModeChangedListener(it) }
      listener = null
    }
  }
}
