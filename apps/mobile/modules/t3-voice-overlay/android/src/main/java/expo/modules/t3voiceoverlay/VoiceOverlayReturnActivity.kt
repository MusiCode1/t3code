package expo.modules.t3voiceoverlay

import android.app.Activity
import android.os.Bundle

class VoiceOverlayReturnActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    VoiceOverlayService.openFromNotification(intent.getStringExtra(VoiceOverlayService.EXTRA_SESSION))
    finish()
  }
}
