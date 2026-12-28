package expo.modules.t3voiceoverlay

import android.app.KeyguardManager
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import com.facebook.react.bridge.ReactContext
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class T3VoiceOverlayModule : Module() {
  private val inbox = assistantInbox.Bridge()
  private val changed: (Int?) -> Unit = { id ->
    sendEvent("onInstantAssistant", if (id == null) emptyMap() else mapOf("cancelled" to id))
  }
  private val overlayStart = VoiceOverlayStart()
  private val returnRequested: () -> Unit = { sendEvent("onOverlayReturnRequested", emptyMap<String, Any>()) }

  override fun definition() = ModuleDefinition {
    Name("T3VoiceOverlay")
    Events(
      "onAction", "onInstantAssistant",
      "onSubmitText",
      "onPhoneShareChanged",
      "onRecordingEnded",
      "onRecordingTick",
      "onAssistantLaunch",
      "onAssistantPanelDismissed",
      "onOverlayReturnRequested"
    )
    Constant("supportsRecordingTicks") { true }
    Function("configureAssistant") { configuration: String ->
      appContext.reactContext?.let { InstantAssistant.settings(it).edit().putString("configuration", configuration).apply() }
    }
    AsyncFunction("instantRequest") { InstantAssistant.current() }.runOnQueue(Queues.MAIN)
    Function("instantCurrent") { id: Int -> InstantAssistant.current()?.get("id") == id }
    AsyncFunction("recoverAssistantAudio") { project: String? ->
      appContext.reactContext?.let { inbox.recover(it.filesDir, project) } ?: emptyList()
    }
    Function("finishAssistantAudio") { id: String, token: String, adopted: Boolean ->
      inbox.finish(id, token, adopted)
    }
    AsyncFunction("instantFiles") { InstantAssistant.files(inbox) }.runOnQueue(Queues.MAIN)
    AsyncFunction("instantAudio") { id: Int, promise: Promise -> InstantAssistant.awaitFile(id, inbox, promise) }.runOnQueue(Queues.MAIN)
    AsyncFunction("instantDone") { id: Int, failed: Boolean -> InstantAssistant.complete(id, failed) }.runOnQueue(Queues.MAIN)
    AsyncFunction("stopInstantAudio") { id: String, discard: Boolean -> AssistantAudio.stop(discard, id) }.runOnQueue(Queues.MAIN)
    AsyncFunction("buttonAudio") { id: String, quiet: Int, environmentId: String, threadId: String, wakeWord: String?, promise: Promise ->
      val context = appContext.reactContext
      if (context == null || !expo.modules.audio.VoiceOverlayRecordingLease.active) promise.resolve(null)
      else AssistantAudio.start(context, quiet, false, id, wakeWord = wakeWord,
        environmentId = environmentId, threadId = threadId) { result ->
        if (result.saved) InstantAssistant.recoverSaved()
        promise.resolve(result.entry?.let(inbox::offer))
      }
    }.runOnQueue(Queues.MAIN)
    Function("elapsedRealtime") { SystemClock.elapsedRealtime().toDouble() }
    OnCreate {
      VoiceOverlayService.onReturnRequested = returnRequested
      VoiceAssistantPanel.onDismiss = { sendEvent("onAssistantPanelDismissed", emptyMap<String, Any>()) }
      InstantAssistant.changed = changed
      VoiceAssistantLaunch.notify = { sendEvent("onAssistantLaunch", emptyMap<String, Any>()) }
      VoiceRecordingService.emit = { reason -> sendEvent("onRecordingEnded", mapOf("reason" to reason)) }
      VoiceOverlayService.emit = { action, sessionId ->
        sendEvent("onAction", mapOf("action" to action, "sessionId" to sessionId))
      }
      VoiceOverlayService.onRecordingTick = { sessionId ->
        sendEvent("onRecordingTick", mapOf("sessionId" to sessionId))
      }
      VoiceOverlayService.onSubmitText = { text, sessionId ->
        sendEvent("onSubmitText", mapOf("text" to text, "sessionId" to sessionId))
      }
      SharedPhoneService.onStateChanged = { state ->
        sendEvent("onPhoneShareChanged", state)
      }
    }
    OnDestroy {
      if (VoiceOverlayService.onReturnRequested === returnRequested) VoiceOverlayService.onReturnRequested = null
      VoiceAssistantPanel.onDismiss = null
      inbox.close()
      if (InstantAssistant.changed === changed) InstantAssistant.changed = null
      VoiceAssistantLaunch.notify = null
      VoiceOverlayService.emit = null
      VoiceOverlayService.onRecordingTick = null
      VoiceOverlayService.onSubmitText = null
      VoiceRecordingService.emit = null
      SharedPhoneService.onStateChanged = null
      SharedPhoneService.stopSharing()
      appContext.reactContext?.let { VoiceOverlayService.stop(it) }
      appContext.reactContext?.let { context ->
        Handler(Looper.getMainLooper()).post { VoiceRecordingService.stop(context) }
      }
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
    AsyncFunction("phoneSettings") { command: String, value: String ->
      appContext.reactContext?.let { PhoneNotifications.settings(it, command, value) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("shareAssistant") { key: String, title: String, stop: String, phrase: String, namedPhrase: String, duck: Boolean ->
      runCatching { PhoneNotifications.connected?.begin(key, title, stop, phrase, namedPhrase, duck) == true }.getOrDefault(false)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("setAnnouncementDucking") { key: String, duck: Boolean ->
      if (PhoneNotifications.connected?.lease == key) PhoneAnnouncement.duck = duck
      Unit
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("startPhoneShare") { lease: String, singleApp: Boolean ->
      SharedPhoneService.startSharing(lease, singleApp)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("invalidateReplies") { lease: String ->
      PhoneNotifications.connected?.invalidateReplies(lease)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("stopPhoneShare") { lease: String? ->
      SharedPhoneService.stopSharing(lease)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("pickPhoneShareApp") { lease: String ->
      SharedPhoneService.pickCurrentApp(lease)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("openAccessibilitySettings") {
      appContext.reactContext?.let(SharedPhoneService::openAccessibilitySettings) == true
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("phoneShareState") {
      SharedPhoneService.state()
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("phoneShared") { lease: String ->
      PhoneNotifications.connected?.lease == lease || SharedPhoneService.active?.valid(lease) == true
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("phoneAction") { lease: String, args: Map<String, Any?>, promise: Promise ->
      val service = SharedPhoneService.active
      val assistant = PhoneNotifications.connected
      if (assistant != null && assistant.lease == lease) {
        promise.resolve(runCatching { assistant.execute(args) }.getOrDefault("Outcome unknown. Do not retry."))
      } else if (service == null) promise.resolve("Stopped")
      else service.execute(lease, args) { promise.resolve(it) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("previewAssistantScreen") { environment: String, thread: String, title: String, promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        AssistantScreen.clear()
        promise.resolve(null)
      } else {
        AssistantScreen.preview(activity, environment, thread, title) { promise.resolve(null) }
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("bindAssistantScreen") { environment: String, thread: String, id: String ->
      appContext.reactContext?.let { AssistantScreen.bind(it, environment, thread, id) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("consumeAssistantScreen") { environment: String, thread: String, id: String, promise: Promise ->
      val image = appContext.reactContext?.let { AssistantScreen.consume(it, environment, thread, id) }
      if (image == null) promise.resolve(null)
      else java.util.concurrent.ForkJoinPool.commonPool().execute {
        promise.resolve(runCatching { AssistantScreen.encode(image) }.getOrNull())
      }
    }.runOnQueue(Queues.MAIN)
    Function("assistantBusy") { busy: Boolean -> VoiceAssistantLaunch.busy = busy }
    AsyncFunction("finishExternal") { deadline: Double -> VoiceAssistantLaunch.finishExternal(deadline.toLong()) }.runOnQueue(Queues.MAIN)
    AsyncFunction("takeAssistantLaunch") {
      val activity = appContext.currentActivity
      if (activity == null || activity.isFinishing ||
        activity.getSystemService(KeyguardManager::class.java)?.isDeviceLocked != false
      ) null else VoiceAssistantLaunch.take()
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("showAssistantPanel") { model: Map<String, Any?> ->
      val activity = appContext.currentActivity
      val reactContext = appContext.reactContext as? ReactContext
      activity != null && reactContext != null && VoiceAssistantPanel.show(activity, model, reactContext)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("awaitAssistantPanelDismissal") { panelId: String, promise: Promise ->
      VoiceAssistantPanel.awaitDismissal(panelId) { promise.resolve(null) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("updateAssistantPanel") { model: Map<String, Any?> ->
      VoiceAssistantPanel.update(model)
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
    AsyncFunction("peekOverlayReturnRequest") {
      val activity = appContext.currentActivity
      if (activity == null || activity.isFinishing || activity.isDestroyed || !activity.hasWindowFocus() ||
        activity.getSystemService(KeyguardManager::class.java)?.isDeviceLocked != false
      ) null else VoiceOverlayService.peekReturnRequest()
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("acknowledgeOverlayReturnRequest") { id: String ->
      VoiceOverlayService.acknowledgeReturnRequest(id)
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
      val activity = appContext.currentActivity ?: return@AsyncFunction false
      activity.startActivity(
        Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${activity.packageName}"))
      )
      true
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("start") { snapshot: Map<String, Any?>, promise: Promise ->
      val activity = appContext.currentActivity
      if (Build.VERSION.SDK_INT < 26 || activity == null) promise.resolve(false)
      else overlayStart.start(activity, snapshot, { appContext.currentActivity === activity }) {
        promise.resolve(it)
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("startRecordingService") { labels: Map<String, String>, promise: Promise ->
      val activity = appContext.currentActivity
      if (Build.VERSION.SDK_INT < 26 || activity == null) promise.resolve(false)
      else VoiceRecordingService.start(activity, labels) { promise.resolve(it) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("stopRecordingService") {
      appContext.reactContext?.let { VoiceRecordingService.stop(it) }
      Unit
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("setOverlayVisible") { visible: Boolean, expanded: Boolean? ->
      VoiceOverlayService.setVisible(visible, expanded)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("update") { snapshot: Map<String, Any?> -> VoiceOverlayService.update(snapshot) }
    AsyncFunction("updateAudioLevels") { levels: List<Double> ->
      val array = FloatArray(levels.size) { levels[it].toFloat() }
      VoiceOverlayService.updateAudioLevels(array)
    }
    AsyncFunction("stop") { sessionId: String, cancelReturn: Boolean ->
      overlayStart.stop(sessionId)
      appContext.reactContext?.let { VoiceOverlayService.stop(it, sessionId, cancelReturn) }
    }.runOnQueue(Queues.MAIN)
  }
}
