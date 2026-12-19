package expo.modules.t3voiceoverlay

import android.Manifest
import android.app.Activity
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class T3VoiceOverlayModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3VoiceOverlay")
    Events("onAction")
    OnCreate { VoiceOverlayService.emit = { sendEvent("onAction", mapOf("action" to it)) } }
    OnDestroy { VoiceOverlayService.emit = null; appContext.reactContext?.stopService(Intent(appContext.reactContext, VoiceOverlayService::class.java)) }
    AsyncFunction("canDrawOverlays") { Settings.canDrawOverlays(appContext.reactContext) }
    AsyncFunction("requestOverlayPermission") {
      val activity = appContext.currentActivity ?: return@AsyncFunction
      activity.startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${activity.packageName}")))
    }
    AsyncFunction("start") { promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null || activity.isFinishing || activity.lifecycleStateUnavailable() || !Settings.canDrawOverlays(activity) ||
        activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED ||
        !activity.getSystemService(NotificationManager::class.java).areNotificationsEnabled() ||
        (Build.VERSION.SDK_INT >= 33 && activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)) {
        promise.resolve(false); return@AsyncFunction
      }
      VoiceOverlayService.start(activity) { promise.resolve(it) }
    }
    AsyncFunction("update") { snapshot: Map<String, Any?> -> VoiceOverlayService.update(snapshot) }
    AsyncFunction("stop") { appContext.reactContext?.stopService(Intent(appContext.reactContext, VoiceOverlayService::class.java)) }
  }
}

private fun Activity.lifecycleStateUnavailable(): Boolean = !hasWindowFocus()
