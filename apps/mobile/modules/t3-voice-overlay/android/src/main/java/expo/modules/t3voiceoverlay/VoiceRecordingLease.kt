package expo.modules.t3voiceoverlay

import expo.modules.audio.VoiceOverlayRecordingLease

/** The recorder may run in the background while either service holds the microphone. */
internal object VoiceRecordingLease {
  private val holders = mutableSetOf<Any>()

  @Synchronized
  fun set(holder: Any, held: Boolean) {
    if (held) holders.add(holder) else holders.remove(holder)
    VoiceOverlayRecordingLease.active = holders.isNotEmpty()
  }
}
