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
  private var mode: String? = null
  private var freshThread = false
  var externalUntil = 0L
    private set
  @Volatile var busy = false
  private var nextExternalAt = 0L
  fun reserve(): Long {
    val now = SystemClock.elapsedRealtime()
    if (busy || now < externalUntil || now < nextExternalAt || pendingUntil > now) return 0L
    externalUntil = now + REQUEST_TIMEOUT_MS
    return externalUntil
  }
  fun finishExternal(deadline: Long) {
    if (deadline != externalUntil) return
    externalUntil = 0L
    nextExternalAt = SystemClock.elapsedRealtime() + 1500L
  }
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

  fun request(command: Boolean = false, requested: String? = null, newThread: Boolean = false) {
    mode = requested
    freshThread = newThread
    if (command) clear()
    voiceCommand = command
    pendingUntil = SystemClock.elapsedRealtime() + REQUEST_TIMEOUT_MS
    runCatching { notify?.invoke() }
  }

  fun take(): Map<String, Any>? {
    if (pendingUntil == 0L) return null
    val valid = pendingUntil > SystemClock.elapsedRealtime()
    pendingUntil = 0
    if (!valid && mode == null) return null
    if (voiceCommand) nextCommandAt = SystemClock.elapsedRealtime() + 1500L
    return mapOf("command" to voiceCommand, "mode" to (mode ?: ""), "newThread" to freshThread,
      "deadline" to externalUntil.toDouble())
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
  private var deadline = 0L
  private var handedOff = false
  private var resumed = false
  private var command = false
  private var mode: String? = null
  private var newThread = false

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

    if (!command) {
      mode = runCatching { intent.getStringExtra("mode") }.getOrNull()?.takeIf {
        it == "record" || it == "live" || it == "default"
      }
      newThread = runCatching { intent.getBooleanExtra("new_thread", false) }.getOrDefault(false)
      if (mode != null) deadline = VoiceAssistantLaunch.reserve()
      if (mode != null && deadline == 0L) {
        finish()
        return
      }
      if (mode != null) {
        if (Build.VERSION.SDK_INT >= 27) setTurnScreenOn(true)
        else @Suppress("DEPRECATION") window.addFlags(WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
      }
    }
    AssistantScreen.clear()
    val keyguard = getSystemService(KeyguardManager::class.java)
    if (keyguard != null && (keyguard.isDeviceLocked || (mode != null && keyguard.isKeyguardLocked))) {
      // Occluding a secure keyguard while its PIN prompt is opening can cancel
      // the dismissal. Keep the system prompt on top until the callback succeeds.
      if (mode == null || !keyguard.isDeviceSecure) {
        if (Build.VERSION.SDK_INT >= 27) setShowWhenLocked(true)
        else @Suppress("DEPRECATION") window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED)
      }
      keyguard.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
        override fun onDismissSucceeded() { afterDismiss(keyguard, 20) }
        override fun onDismissCancelled() { cancel() }
        override fun onDismissError() { cancel() }
      })
    } else if (mode != null) {
      // Keep this singleTop activity above the caller for a burst. Otherwise a second
      // launch can bring the caller's task back over MainActivity during startup.
      window.decorView.postDelayed({
        if (resumed) openAssistant() else cancel()
      }, 250L)
    } else {
      openAssistant()
    }
  }

  override fun onResume() {
    super.onResume()
    resumed = true
  }

  override fun onPause() {
    resumed = false
    super.onPause()
  }

  override fun onDestroy() {
    // Back can destroy the activity before Android delivers onDismissCancelled.
    if (!handedOff && deadline != 0L) VoiceAssistantLaunch.finishExternal(deadline)
    super.onDestroy()
  }

  private fun afterDismiss(keyguard: KeyguardManager, remaining: Int) {
    if (isFinishing || isDestroyed) return
    if (!keyguard.isDeviceLocked && !keyguard.isKeyguardLocked) openAssistant()
    else if (remaining > 0) window.decorView.postDelayed({ afterDismiss(keyguard, remaining - 1) }, 100L)
    else cancel()
  }

  private fun cancel() {
    if (mode != null) VoiceAssistantLaunch.finishExternal(deadline)
    finish()
  }

  private fun openAssistant() {
    if (isFinishing || isDestroyed || (mode != null && deadline != VoiceAssistantLaunch.externalUntil) ||
      getSystemService(KeyguardManager::class.java)?.isDeviceLocked == true
    ) {
      finish()
      return
    }
    if (mode == "record" && intent.getBooleanExtra("surface_probe", false) &&
      applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0) {
      val start = SystemClock.elapsedRealtime()
      VoiceOverlayService.start(this, mapOf("sessionId" to "probe", "panelTitle" to "Voice", "status" to "Opening", "microphoneService" to true)) { ready ->
        android.util.Log.i("VoiceProbe", "overlay=$ready elapsed=" + (SystemClock.elapsedRealtime() - start))
        if (ready) {
          handedOff = true
          val host = (application as com.facebook.react.ReactApplication).reactHost
          val display = getSystemService(android.hardware.display.DisplayManager::class.java)!!.getDisplay(0)
          host?.createSurface(applicationContext.createDisplayContext(display), "VoiceProbe", null)?.start()
        }
        finish()
      }
      return
    }
    if (command || mode != null || newThread || (!VoiceOverlayService.showForAssistant() && !VoiceAssistantPanel.isShowing())) {
      val launch = VoiceAssistantLaunch.appIntent(this)
      if (launch != null) {
        VoiceAssistantLaunch.request(command, mode, newThread)
        try {
          startActivity(launch)
          handedOff = true
        } catch (_: RuntimeException) {
          VoiceAssistantLaunch.clear()
        }
      }
    }
    finish()
  }
}
