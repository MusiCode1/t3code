package expo.modules.t3voiceoverlay

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.WindowManager

internal object VoiceAssistantLaunch {
  private const val REQUEST_TIMEOUT_MS = 30_000L
  private var pendingUntil = 0L
  private var voiceCommand = false
  private var nextCommandAt = 0L
  private var selection: Map<String, String>? = null
  private var selectionUntil = 0L
  var notify: (() -> Unit)? = null

  fun acceptCommand(): Boolean {
    val now = SystemClock.elapsedRealtime()
    if (now < nextCommandAt || (voiceCommand && pendingUntil > now)) return false
    nextCommandAt = now + 1500L
    return true
  }

  fun request(command: Boolean = false) {
    if (command) clear()
    voiceCommand = command
    pendingUntil = SystemClock.elapsedRealtime() + REQUEST_TIMEOUT_MS
    runCatching { notify?.invoke() }
  }

  fun take(): String? {
    val valid = pendingUntil > SystemClock.elapsedRealtime()
    pendingUntil = 0
    if (!valid) return null
    if (voiceCommand) nextCommandAt = SystemClock.elapsedRealtime() + 1500L
    return if (voiceCommand) "record" else "assist"
  }

  fun select(environmentId: String, threadId: String, mode: String) {
    selection = mapOf("environmentId" to environmentId, "threadId" to threadId, "mode" to mode)
    selectionUntil = SystemClock.elapsedRealtime() + REQUEST_TIMEOUT_MS
    runCatching { notify?.invoke() }
  }

  fun takeSelection(): Map<String, String>? {
    val value = selection.takeIf { selectionUntil > SystemClock.elapsedRealtime() }
    selection = null
    selectionUntil = 0
    return value
  }

  fun clear() {
    pendingUntil = 0
    selection = null
    selectionUntil = 0
  }

  fun appIntent(context: Context): Intent? =
    context.packageManager.getLaunchIntentForPackage(context.packageName)
      ?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
}

class VoiceAssistantActivity : Activity() {
  private var command = false

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    command = intent.action == Intent.ACTION_VOICE_COMMAND
    if (Build.VERSION.SDK_INT < 26 || savedInstanceState != null ||
      (intent.action != Intent.ACTION_ASSIST && !command) ||
      (command && !VoiceAssistantLaunch.acceptCommand())
    ) {
      finish()
      return
    }

    AssistantScreen.clear()
    val keyguard = getSystemService(KeyguardManager::class.java)
    if (keyguard?.isDeviceLocked == true) {
      if (Build.VERSION.SDK_INT >= 27) {
        setShowWhenLocked(true)
      } else {
        @Suppress("DEPRECATION")
        window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED)
      }
      keyguard.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
        override fun onDismissSucceeded() { openAssistant() }
        override fun onDismissCancelled() { finish() }
        override fun onDismissError() { finish() }
      })
    } else {
      openAssistant()
    }
  }

  private fun openAssistant() {
    if (isFinishing || isDestroyed ||
      getSystemService(KeyguardManager::class.java)?.isDeviceLocked == true
    ) {
      finish()
      return
    }
    if (command || (!VoiceOverlayService.showForAssistant() && !VoiceAssistantPanel.isShowing())) {
      val launch = VoiceAssistantLaunch.appIntent(this)
      if (launch != null) {
        VoiceAssistantLaunch.request(command)
        try {
          startActivity(launch)
        } catch (_: RuntimeException) {
          VoiceAssistantLaunch.clear()
        }
      }
    }
    finish()
  }
}
