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
  var notify: (() -> Unit)? = null

  fun request() {
    pendingUntil = SystemClock.elapsedRealtime() + REQUEST_TIMEOUT_MS
    notify?.invoke()
  }

  fun take(): Boolean {
    val valid = pendingUntil > SystemClock.elapsedRealtime()
    pendingUntil = 0
    return valid
  }

  fun clear() {
    pendingUntil = 0
  }

  fun appIntent(context: Context): Intent? =
    context.packageManager.getLaunchIntentForPackage(context.packageName)
      ?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
}

class VoiceAssistantActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    if (Build.VERSION.SDK_INT < 26 || intent.action != Intent.ACTION_ASSIST || savedInstanceState != null) {
      finish()
      return
    }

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
    if (!VoiceOverlayService.showForAssistant()) {
      val launch = VoiceAssistantLaunch.appIntent(this)
      if (launch != null) {
        VoiceAssistantLaunch.request()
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
