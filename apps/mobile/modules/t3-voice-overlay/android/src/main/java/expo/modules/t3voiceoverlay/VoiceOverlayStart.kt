package expo.modules.t3voiceoverlay

import android.Manifest
import android.app.Activity
import android.app.NotificationManager
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.ViewTreeObserver

internal class VoiceOverlayStart {
  private val main = Handler(Looper.getMainLooper())
  private var cancelPending: (() -> Unit)? = null
  private var pendingSessionId: String? = null

  fun start(
    activity: Activity,
    snapshot: Map<String, Any?>,
    isCurrent: () -> Boolean,
    done: (Boolean) -> Unit
  ) {
    stop()
    fun launch() {
      if (!isCurrent() || activity.isFinishing || activity.isDestroyed ||
        !activity.hasWindowFocus() || !Settings.canDrawOverlays(activity) ||
        (snapshot["microphoneService"] != false &&
          activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) ||
        activity.getSystemService(NotificationManager::class.java)?.areNotificationsEnabled() != true
      ) {
        done(false)
      } else {
        VoiceOverlayService.start(activity, snapshot, done)
      }
    }
    if (activity.hasWindowFocus()) {
      launch()
      return
    }

    // The permission result can arrive before Android restores the activity's window focus.
    val observer = activity.window.decorView.viewTreeObserver
    if (!observer.isAlive) {
      done(false)
      return
    }
    lateinit var listener: ViewTreeObserver.OnWindowFocusChangeListener
    lateinit var timeout: Runnable
    fun finish(resumed: Boolean) {
      if (observer.isAlive) observer.removeOnWindowFocusChangeListener(listener)
      main.removeCallbacks(timeout)
      cancelPending = null
      pendingSessionId = null
      if (resumed) launch() else done(false)
    }
    listener = ViewTreeObserver.OnWindowFocusChangeListener { focused ->
      if (focused) finish(true)
    }
    timeout = Runnable { finish(false) }
    pendingSessionId = snapshot["sessionId"] as? String
    cancelPending = { finish(false) }
    observer.addOnWindowFocusChangeListener(listener)
    main.postDelayed(timeout, 3000)
  }

  fun stop(sessionId: String? = null) {
    if (sessionId == null || sessionId == pendingSessionId) cancelPending?.invoke()
  }
}
