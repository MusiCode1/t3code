package expo.modules.t3voiceoverlay

import android.Manifest
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class T3VoiceOverlayModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3VoiceOverlay")
    Events("onAction")
    Function("elapsedRealtime") { SystemClock.elapsedRealtime().toDouble() }
    OnCreate {
      VoiceOverlayService.emit = { sendEvent("onAction", mapOf("action" to it)) }
    }
    OnDestroy {
      VoiceOverlayService.emit = null
      appContext.reactContext?.let { VoiceOverlayService.stop(it) }
    }
    Function("isAvailable") {
      val context = appContext.reactContext ?: return@Function false
      if (Build.VERSION.SDK_INT < 26) return@Function false
      try {
        context.packageManager.getServiceInfo(ComponentName(context, VoiceOverlayService::class.java), 0)
        true
      } catch (_: PackageManager.NameNotFoundException) {
        false
      }
    }
    AsyncFunction("canDrawOverlays") {
      appContext.reactContext?.let(Settings::canDrawOverlays) == true
    }
    AsyncFunction("requestOverlayPermission") {
      appContext.currentActivity?.let { activity ->
        activity.startActivity(
          Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${activity.packageName}"))
        )
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("start") { snapshot: Map<String, Any?>, promise: Promise ->
      val activity = appContext.currentActivity
      if (
        Build.VERSION.SDK_INT < 26 || activity == null || activity.isFinishing ||
        !activity.hasWindowFocus() || !Settings.canDrawOverlays(activity) ||
        activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED ||
        activity.getSystemService(NotificationManager::class.java)?.areNotificationsEnabled() != true ||
        (Build.VERSION.SDK_INT >= 33 &&
          activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
      ) {
        promise.resolve(false)
      } else {
        VoiceOverlayService.start(activity, snapshot) { promise.resolve(it) }
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("update") { snapshot: Map<String, Any?> -> VoiceOverlayService.update(snapshot) }
    AsyncFunction("stop") { appContext.reactContext?.let { VoiceOverlayService.stop(it) } }
  }
}
