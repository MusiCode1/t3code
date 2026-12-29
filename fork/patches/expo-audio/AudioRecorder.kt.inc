  private val messageFocus = RecordingAudio.recorder {
    context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  }
  val focusGranted get() = messageFocus.held
  private var screenGuard: android.content.BroadcastReceiver? = null

  private fun finishMessageFocus() {
    screenGuard?.let { runCatching { context.unregisterReceiver(it) } }
    screenGuard = null
    messageFocus.close()
  }

  private fun guardHandsFreeRecording() {
    val guard = object : android.content.BroadcastReceiver() {
      override fun onReceive(context: Context, intent: android.content.Intent) {
        if (screenGuard === this && isRecording) stopRecording()
      }
    }
    ContextCompat.registerReceiver(context, guard,
      android.content.IntentFilter(android.content.Intent.ACTION_SCREEN_OFF), ContextCompat.RECEIVER_NOT_EXPORTED)
    screenGuard = guard
    val keyguard = context.getSystemService(android.app.KeyguardManager::class.java)
    check(keyguard != null && !keyguard.isDeviceLocked && !keyguard.isKeyguardLocked &&
      context.getSystemService(android.os.PowerManager::class.java)?.isInteractive == true)
  }
