package expo.modules.t3voiceoverlay

import android.Manifest
import android.app.KeyguardManager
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
    Events("onAction", "onAssistantLaunch")
    Function("elapsedRealtime") { SystemClock.elapsedRealtime().toDouble() }
    OnCreate {
      VoiceAssistantLaunch.notify = { sendEvent("onAssistantLaunch", emptyMap<String, Any>()) }
      VoiceOverlayService.emit = { action, sessionId ->
        sendEvent("onAction", mapOf("action" to action, "sessionId" to sessionId))
      }
    }
    OnDestroy {
      VoiceAssistantLaunch.notify = null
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
    AsyncFunction("assistantRole") {
      appContext.reactContext?.let(VoiceAssistantSettings::status) ?: "unavailable"
    }
    AsyncFunction("chooseAssistant") {
      appContext.currentActivity?.let(VoiceAssistantSettings::choose) ?: false
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("takeAssistantLaunch") {
      val activity = appContext.currentActivity
      activity != null && !activity.isFinishing &&
        activity.getSystemService(KeyguardManager::class.java)?.isDeviceLocked != true &&
        VoiceAssistantLaunch.take()
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("showAssistantPanel") { model: Map<String, Any?> ->
      appContext.currentActivity?.let { VoiceAssistantPanel.show(it, model) } ?: false
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("takeAssistantSelection") {
      val activity = appContext.currentActivity
      if (activity == null || activity.isFinishing ||
        activity.getSystemService(KeyguardManager::class.java)?.isDeviceLocked == true
      ) null else VoiceAssistantLaunch.takeSelection()
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("returnToPreviousApp") {
      appContext.currentActivity?.moveTaskToBack(true) ?: false
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("bringConversationToFront") {
      val context = appContext.reactContext ?: return@AsyncFunction false
      val launch = VoiceAssistantLaunch.appIntent(context) ?: return@AsyncFunction false
      try {
        context.startActivity(launch)
        true
      } catch (_: RuntimeException) {
        false
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("getAssistantPin") {
      appContext.reactContext?.let { VoiceAssistantSettings.storage(it).getString("pin", null) }
    }
    AsyncFunction("setAssistantPin") { pin: String? ->
      appContext.reactContext?.let {
        VoiceAssistantSettings.storage(it).edit().putString("pin", pin).apply()
      }
      Unit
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
        (snapshot["microphoneService"] != false &&
          activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) ||
        activity.getSystemService(NotificationManager::class.java)?.areNotificationsEnabled() != true ||
        (Build.VERSION.SDK_INT >= 33 &&
          activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
      ) {
        promise.resolve(false)
      } else {
        VoiceOverlayService.start(activity, snapshot) { promise.resolve(it) }
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("setOverlayVisible") { visible: Boolean, expanded: Boolean? ->
      VoiceOverlayService.setVisible(visible, expanded)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("update") { snapshot: Map<String, Any?> -> VoiceOverlayService.update(snapshot) }
    AsyncFunction("stop") { appContext.reactContext?.let { VoiceOverlayService.stop(it) } }
  }
}
