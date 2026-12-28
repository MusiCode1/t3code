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
  private var waitingForUnlock = false
  private var sentence: AssistantInbox.Entry? = null
  private var source: String? = null
  private var panel: LockedAssistant? = null
  private val preferences by lazy { InstantAssistant.config(this) }

  @Suppress("DEPRECATION")
  private fun receiveSentence() {
    val uri = runCatching { intent.getParcelableExtra<android.net.Uri>(Intent.EXTRA_STREAM) }.getOrNull()
    if (uri == null || uri.scheme != "content") { finish(); return }
    if (intent.type != "audio/wav" || intent.getStringExtra("mode") != "sentence" ||
      !preferences.optBoolean("enabled") || preferences.optString("project").isEmpty()) {
      VoiceAssistantLaunch.appIntent(this)?.let { target ->
        target.action = Intent.ACTION_SEND
        target.type = intent.type
        target.putExtra(Intent.EXTRA_STREAM, uri)
        target.clipData = android.content.ClipData.newRawUri("audio", uri)
        target.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        runCatching { startActivity(target) }
      }
      finish()
      return
    }
    // A caller must grant access to this item, even if T3 itself could otherwise read it.
    if (checkUriPermission(uri, android.os.Process.myPid(), android.os.Process.myUid(),
        Intent.FLAG_GRANT_READ_URI_PERMISSION) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
      finish()
      return
    }
    source = uri.toString()
    mode = "sentence"
    newThread = intent.getBooleanExtra("new_thread", false)
    val word = wakeWord(intent)
    kotlin.concurrent.thread(name = "Copy assistant sentence") {
      val result = AssistantAudio.copy(applicationContext, uri, preferences.optString("project"), word)
      runOnUiThread {
        val copied = result.entry
        if (result.saved) InstantAssistant.recoverSaved()
        if (isFinishing || isDestroyed) InstantAssistant.release(copied)
        else if (copied == null) { MediaButtonTone.REJECTED.play(); finish() }
        else { sentence = copied; unlock() }
      }
    }
  }

  private fun wakeWord(from: Intent) = runCatching { from.getStringExtra("wake_word") }.getOrNull()
    ?.takeIf { it.length in 1..48 && it.none { c -> c.isISOControl() } }?.trim().orEmpty()

  private fun instant(locked: Boolean): Boolean {
    val selected = mode ?: return false
    if (!preferences.optBoolean("enabled") || preferences.optString("project").isEmpty()) return false
    if (!android.provider.Settings.canDrawOverlays(this) ||
      checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED ||
      getSystemService(android.app.NotificationManager::class.java)?.areNotificationsEnabled() != true) {
      MediaButtonTone.REJECTED.play()
      android.widget.Toast.makeText(this, preferences.optString("failed"), android.widget.Toast.LENGTH_LONG).show()
      finish()
      return true
    }
    val actual = if (selected == "default") preferences.optString("default","record") else selected
    val file = sentence
    sentence = null
    InstantAssistant.launch(this, actual, newThread, locked, file, source, wakeWord(intent)) { started ->
      if (started && locked && !isDestroyed) {
        panel = LockedAssistant(this)
        InstantAssistant.lockPanel = panel
        panel?.status?.text = InstantAssistant.label(if (actual == "record") "recording" else "connecting")
      } else finish()
    }
    return true
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    if (intent.action == Intent.ACTION_SEND) { if(savedInstanceState==null) receiveSentence() else finish(); return }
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
    unlock()
  }

  private fun unlock() {
    val keyguard = getSystemService(KeyguardManager::class.java)
    if (mode != null && preferences.optBoolean("locked") && keyguard?.isDeviceLocked == true &&
      preferences.optBoolean("enabled") && preferences.optString("project").isNotEmpty()) {
      if (Build.VERSION.SDK_INT >= 27) { setShowWhenLocked(true); setTurnScreenOn(true) }
      else @Suppress("DEPRECATION") window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
      window.decorView.post { if (!isFinishing && !isDestroyed) instant(true) }
      return
    }
    if (keyguard != null && (keyguard.isDeviceLocked || (mode != null && keyguard.isKeyguardLocked))) {
      // Occluding a secure keyguard while its PIN prompt is opening can cancel
      // the dismissal. Keep the system prompt on top until the callback succeeds.
      if (mode == null || !keyguard.isDeviceSecure) {
        if (Build.VERSION.SDK_INT >= 27) setShowWhenLocked(true)
        else @Suppress("DEPRECATION") window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED)
      }
      waitingForUnlock = sentence != null
      keyguard.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
        override fun onDismissSucceeded() { afterDismiss(keyguard, 20) }
        override fun onDismissCancelled() { cancel() }
        override fun onDismissError() { cancel() }
      })
      if (waitingForUnlock) window.decorView.post { resumeSentence() }
    } else if (mode != null && preferences.optBoolean("enabled") && preferences.optString("project").isNotEmpty()) {
      window.decorView.post { if (!isFinishing && !isDestroyed) openAssistant() }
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

  override fun onNewIntent(next: Intent) {
    super.onNewIntent(next)
    if (next.action != Intent.ACTION_SEND || panel == null) return
    // A locked panel is singleTop. Keep its controls alive while copying a second sentence.
    if (!preferences.optBoolean("enabled") || next.type != "audio/wav" ||
      next.getStringExtra("mode") != "sentence") return
    @Suppress("DEPRECATION")
    val uri = next.getParcelableExtra<android.net.Uri>(Intent.EXTRA_STREAM) ?: return
    if (checkUriPermission(uri, android.os.Process.myPid(), android.os.Process.myUid(),
        Intent.FLAG_GRANT_READ_URI_PERMISSION) != android.content.pm.PackageManager.PERMISSION_GRANTED) return
    val word = wakeWord(next)
    kotlin.concurrent.thread(name = "Copy additional sentence") {
      val result = AssistantAudio.copy(applicationContext, uri, preferences.optString("project"), word)
      runOnUiThread {
        val file = result.entry
        if (file == null) {
          if (result.saved) InstantAssistant.recoverSaved()
          return@runOnUiThread
        }
        if (isFinishing || isDestroyed) InstantAssistant.release(file)
        else InstantAssistant.launch(this, "sentence", true, true, file, uri.toString(), word) {}
      }
    }
  }

  override fun onResume() {
    super.onResume()
    resumed = true
    resumeSentence()
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) resumeSentence()
  }

  // With the sender behind keyguard Android can resume us without a dismissal callback.
  private fun resumeSentence(remaining: Int = 20) {
    if (!resumed || !waitingForUnlock || sentence == null || !hasWindowFocus()) return
    val guard = getSystemService(KeyguardManager::class.java) ?: return
    if (isFinishing || isDestroyed) return
    if (!guard.isDeviceLocked && !guard.isKeyguardLocked) openAssistant()
    else if (remaining > 0) window.decorView.postDelayed({ resumeSentence(remaining - 1) }, 100L)
  }

  override fun onPause() {
    resumed = false
    super.onPause()
  }

  override fun onDestroy() {
    // Back can destroy the activity before Android delivers onDismissCancelled.
    if (!handedOff && deadline != 0L) VoiceAssistantLaunch.finishExternal(deadline)
    InstantAssistant.release(sentence)
    if (panel != null && InstantAssistant.lockPanel === panel) {
      InstantAssistant.lockPanel = null
      VoiceOverlayService.stop(this, InstantAssistant.session)
    }
    super.onDestroy()
  }

  private fun afterDismiss(keyguard: KeyguardManager, remaining: Int) {
    if (isFinishing || isDestroyed) return
    if (!keyguard.isDeviceLocked && !keyguard.isKeyguardLocked) openAssistant()
    else if (remaining > 0) window.decorView.postDelayed({ afterDismiss(keyguard, remaining - 1) }, 100L)
    else cancel()
  }

  private fun cancel() {
    if (mode == "sentence" && sentence == null) return
    waitingForUnlock = false
    if (mode != null) VoiceAssistantLaunch.finishExternal(deadline)
    finish()
  }

  private fun openAssistant() {
    if (mode == "sentence") {
      if (sentence == null) return
      waitingForUnlock = false
    }
    if (isFinishing || isDestroyed || (deadline != 0L && deadline != VoiceAssistantLaunch.externalUntil) ||
      getSystemService(KeyguardManager::class.java)?.isDeviceLocked == true
    ) {
      finish()
      return
    }
    if (instant(false)) return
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
