package expo.modules.audio

object VoiceOverlayRecordingLease {
  @Volatile var mediaPlayback: Boolean = false
  @Volatile var active: Boolean = false
}
