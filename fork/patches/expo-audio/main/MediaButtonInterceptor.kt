package expo.modules.audio

import android.content.Intent
import android.view.KeyEvent
import androidx.core.content.IntentCompat

/** Lets one app feature claim headset and remote keys before any player session handles them. */
object MediaButtonInterceptor {
  @Volatile var systemListener = false
  @Volatile var keepMusicTarget = false
  @Volatile var speechNavigation: ((KeyEvent) -> Boolean)? = null
  @Volatile var handler: ((KeyEvent) -> Boolean)? = null

  @Volatile var navigation: ((KeyEvent) -> Boolean)? = null
  @Volatile var recording = false

  fun intercept(intent: Intent): Boolean {
    val key = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_KEY_EVENT, KeyEvent::class.java)
    if (key == null) return false
    if (handler?.invoke(key) == true) return true
    if (recording) return key.keyCode == KeyEvent.KEYCODE_MEDIA_NEXT ||
      key.keyCode == KeyEvent.KEYCODE_MEDIA_PREVIOUS
    return navigation?.invoke(key) == true
  }
}
