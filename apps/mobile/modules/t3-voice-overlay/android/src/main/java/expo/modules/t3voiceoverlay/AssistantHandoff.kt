package expo.modules.t3voiceoverlay

/** Only the current launch can wait for, or consume, its recording. */
internal class AssistantHandoff {
  private var id: Int? = null
  private var waiter: ((AssistantInbox.Entry?) -> Unit)? = null
  private var consumed = false
  var pending: AssistantInbox.Entry? = null
    private set

  fun begin(number: Int, entry: AssistantInbox.Entry?) {
    check(id == null)
    id = number
    consumed = false
    pending = entry
  }

  fun await(number: Int, resolve: (AssistantInbox.Entry?) -> Unit) {
    if (number != id || waiter != null || consumed) return resolve(null)
    waiter = resolve
    settle()
  }

  fun captured(number: Int, entry: AssistantInbox.Entry): Boolean {
    if (number != id) return false
    pending = entry
    settle()
    return true
  }

  private fun settle() {
    val resolve = waiter ?: return
    val entry = pending ?: return
    waiter = null
    pending = null
    consumed = true
    resolve(entry)
  }

  fun end(): AssistantInbox.Entry? {
    id = null
    val entry = pending
    pending = null
    val resolve = waiter
    waiter = null
    resolve?.invoke(null)
    return entry
  }
}
