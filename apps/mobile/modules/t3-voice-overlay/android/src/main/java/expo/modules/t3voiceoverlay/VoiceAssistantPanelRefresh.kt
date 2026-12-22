package expo.modules.t3voiceoverlay

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import java.lang.ref.WeakReference
import java.util.UUID

internal class VoiceAssistantPanelRefresh(reactContext: ReactContext) {
  private val context = WeakReference(reactContext)
  private var id: String? = null
  private var finish: (() -> Unit)? = null

  fun start(): Boolean {
    val reactContext = context.get()?.takeIf { it.hasActiveReactInstance() } ?: return false
    // Moving the source Activity back pauses RN's retry timers even while the chooser is visible.
    val id = UUID.randomUUID().toString()
    val data = Arguments.createMap().apply { putString("panelId", id) }
    HeadlessJsTaskContext.getInstance(reactContext).startTask(
      HeadlessJsTaskConfig("T3VoiceAssistantPanel", data, 0, true)
    )
    this.id = id
    return true
  }

  fun awaitDismissal(panelId: String, resolve: () -> Unit) {
    if (panelId == id && finish == null) finish = resolve else resolve()
  }

  fun close() {
    id = null
    val resolve = finish
    finish = null
    resolve?.invoke()
  }
}
