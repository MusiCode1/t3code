package expo.modules.t3voiceoverlay

import android.app.Activity
import android.app.AlertDialog
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.service.voice.VoiceInteractionService
import android.service.voice.VoiceInteractionSession
import android.service.voice.VoiceInteractionSessionService
import android.util.Base64
import android.view.WindowManager
import android.widget.ImageView
import java.io.ByteArrayOutputStream

class ScreenAssistantService : VoiceInteractionService()

class ScreenSessionService : VoiceInteractionSessionService() {
  override fun onNewSession(args: Bundle?): VoiceInteractionSession = ScreenSession(this)
}

private fun Context.unlocked() = getSystemService(KeyguardManager::class.java)?.isDeviceLocked == false

private class ScreenSession(private val host: Context) : VoiceInteractionSession(host) {
  private val main = Handler(Looper.getMainLooper())
  private var waiting = false
  private val timeout = Runnable { launch(null) }

  override fun onShow(args: Bundle?, showFlags: Int) {
    super.onShow(args, showFlags)
    setUiEnabled(false)
    AssistantScreen.clear()
    waiting = true
    if (showFlags and SHOW_WITH_SCREENSHOT != 0 && host.unlocked()) main.postDelayed(timeout, 850)
    else launch(null)
  }

  override fun onHandleScreenshot(screenshot: Bitmap?) = launch(screenshot)

  private fun launch(image: Bitmap?) {
    if (!waiting) return
    waiting = false
    main.removeCallbacks(timeout)
    if (host.unlocked()) {
      val intent = VoiceAssistantLaunch.appIntent(host)
      if (intent != null) {
        if (image != null) AssistantScreen.offer(host, image)
        VoiceAssistantLaunch.request()
        try {
          startAssistantActivity(intent)
        } catch (_: RuntimeException) {
          VoiceAssistantLaunch.clear()
          AssistantScreen.clear()
        }
      }
    } else {
      runCatching {
        startAssistantActivity(Intent(host, VoiceAssistantActivity::class.java).setAction(Intent.ACTION_ASSIST))
      }
    }
    finish()
  }

  override fun onHide() {
    waiting = false
    main.removeCallbacks(timeout)
    super.onHide()
  }
}

// Only the system session can offer pixels. The exported ACTION_ASSIST activity never supplies them.
internal object AssistantScreen {
  private val main = Handler(Looper.getMainLooper())
  private var bitmap: Bitmap? = null
  private var dialog: AlertDialog? = null
  private var destination: Pair<String, String>? = null
  private var recording: String? = null
  private var overlay = java.lang.ref.WeakReference<android.view.View>(null)

  val attached get() = destination != null
  private var refresh: (() -> Unit)? = null

  fun attach(view: android.view.View, update: () -> Unit) {
    refresh = update
    overlay.get()?.keepScreenOn = false
    overlay = java.lang.ref.WeakReference(view)
    view.keepScreenOn = destination != null
  }

  fun detach(view: android.view.View) {
    if (overlay.get() === view) {
      view.keepScreenOn = false
      overlay.clear()
      refresh = null
    }
  }

  private val expire = Runnable { clear() }

  private var receiverContext: Context? = null
  private val screenOff = object : android.content.BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (intent.action == Intent.ACTION_SCREEN_OFF) clear()
    }
  }

  fun clear() {
    receiverContext?.unregisterReceiver(screenOff)
    receiverContext = null
    main.removeCallbacks(expire)
    overlay.get()?.keepScreenOn = false
    bitmap = null
    destination = null
    recording = null
    refresh?.invoke()
    val previous = dialog
    dialog = null
    previous?.dismiss()
  }

  fun offer(context: Context, image: Bitmap) {
    clear()
    context.applicationContext.registerReceiver(screenOff, android.content.IntentFilter(Intent.ACTION_SCREEN_OFF))
    receiverContext = context.applicationContext
    val scale = minOf(1.0, 1440.0 / maxOf(image.width, image.height))
    bitmap = Bitmap.createScaledBitmap(image, maxOf(1,(image.width * scale).toInt()),
      maxOf(1,(image.height * scale).toInt()), true)
    main.postDelayed(expire, 30_000)
  }

  fun preview(activity: Activity, environment: String, thread: String, title: String, done: () -> Unit) {
    val image = bitmap
    if (image == null || destination != null || dialog != null || !activity.unlocked() ||
        activity.isFinishing || activity.isDestroyed) {
      done()
      return
    }
    val preview = ImageView(activity).apply {
      setImageBitmap(image)
      adjustViewBounds = true
      maxHeight = resources.displayMetrics.heightPixels / 3
    }
    val prompt = AlertDialog.Builder(activity)
      .setTitle(activity.getString(R.string.assistant_screen_title, title))
      .setView(preview)
      .setPositiveButton(R.string.assistant_screen_yes) { _, _ ->
        if (bitmap === image && activity.unlocked()) {
          destination = environment to thread
          overlay.get()?.keepScreenOn = true
          refresh?.invoke()
        }
      }
      .setNegativeButton(R.string.assistant_screen_no, null)
      .create()
    dialog = prompt
    prompt.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE or WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    prompt.setOnDismissListener {
      if (dialog === prompt) {
        dialog = null
        if (destination == null) clear()
      }
      done()
    }
    prompt.show()
  }

  fun bind(context: Context, environment: String, thread: String, id: String) {
    if (destination == null) return
    if (recording != null || !context.unlocked() || destination != (environment to thread)) {
      clear()
      return
    }
    recording = id
    main.removeCallbacks(expire)
    main.postDelayed(expire, 120_000)
  }

  fun consume(context: Context, environment: String, thread: String, id: String): Bitmap? {
    if (recording != id || destination != (environment to thread)) return null
    val result = bitmap.takeIf { context.unlocked() }
    clear()
    return result
  }

  fun encode(image: Bitmap): Map<String, Any>? {
    val buffer = ByteArrayOutputStream()
    if (!image.compress(Bitmap.CompressFormat.JPEG, 82, buffer) || buffer.size() > 2_000_000) return null
    return mapOf("type" to "image", "name" to "screen.jpg", "mimeType" to "image/jpeg",
      "sizeBytes" to buffer.size(), "dataUrl" to "data:image/jpeg;base64," +
        Base64.encodeToString(buffer.toByteArray(), Base64.NO_WRAP))
  }
}
