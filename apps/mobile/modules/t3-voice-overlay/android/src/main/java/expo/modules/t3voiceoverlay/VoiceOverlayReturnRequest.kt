package expo.modules.t3voiceoverlay

internal data class VoiceOverlayReturnTarget(
  val environmentId: String,
  val threadId: String,
  val sessionId: String
) {
  companion object {
    fun from(snapshot: Map<String, Any?>): VoiceOverlayReturnTarget? {
      val environmentId = snapshot["environmentId"] as? String ?: return null
      val threadId = snapshot["threadId"] as? String ?: return null
      val sessionId = snapshot["sessionId"] as? String ?: return null
      if (environmentId.isBlank() || threadId.isBlank() || sessionId.isBlank()) return null
      return VoiceOverlayReturnTarget(environmentId, threadId, sessionId)
    }
  }
}

internal class VoiceOverlayReturnRequest {
  data class Entry(val id: String, val target: VoiceOverlayReturnTarget, val expiresAt: Long) {
    fun payload(now: Long) = mapOf(
      "id" to id,
      "environmentId" to target.environmentId,
      "threadId" to target.threadId,
      "remainingMs" to (expiresAt - now).toDouble()
    )
  }

  private var sequence = 0L
  private var pending: Entry? = null

  fun request(target: VoiceOverlayReturnTarget, now: Long) {
    pending = Entry((++sequence).toString(), target, now + 30_000L)
  }

  fun peek(now: Long): Entry? {
    if (pending?.let { now >= it.expiresAt } == true) pending = null
    return pending
  }

  fun acknowledge(id: String) {
    if (pending?.id == id) pending = null
  }

  fun cancel(sessionId: String): Boolean {
    if (pending?.target?.sessionId != sessionId) return false
    pending = null
    return true
  }
}
