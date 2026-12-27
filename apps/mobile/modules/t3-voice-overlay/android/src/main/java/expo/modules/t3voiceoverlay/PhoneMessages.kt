package expo.modules.t3voiceoverlay

import android.app.Notification
import android.app.RemoteInput
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.service.notification.StatusBarNotification
import org.json.JSONObject

internal data class Incoming(
  val key: String, val app: String, val conversation: String, val sender: String,
  val body: String, val time: Long, val group: Boolean,
) {
  fun data() = JSONObject().put("app", app).put("conversation", conversation)
    .put("sender", sender).put("group", group).put("text", body.take(2000))
}

internal data class Watch(val match: String, val text: String) {
  fun accepts(item: Incoming): Boolean { return text.equals(when (match) {
    "person" -> item.sender
    "conversation" -> item.conversation
    "app" -> item.app
    else -> return false
  }, ignoreCase = true) }
}

@Suppress("DEPRECATION")
internal fun StatusBarNotification.incoming(groups: Boolean): List<Incoming> {
  val n = notification
  if (isOngoing || n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return emptyList()
  val e = n.extras ?: return emptyList()
  fun field(key: String) = e.getCharSequence(key)?.toString()?.trim().orEmpty()
  val title = field(Notification.EXTRA_TITLE)
  val conversation = field(Notification.EXTRA_CONVERSATION_TITLE)
  val messages = e.getParcelableArray(Notification.EXTRA_MESSAGES)
  if (messages == null) {
    // Plain text cannot establish whether a chat is direct. Require the broader opt-in.
    if (!groups || n.category != Notification.CATEGORY_MESSAGE || title.isBlank()) return emptyList()
    val body = field(Notification.EXTRA_TEXT)
    if (body.isBlank() || e.containsKey("android.remoteInputDraft")) return emptyList()
    return listOf(Incoming(key, packageName, title, title, body, 0, true))
  }
  val group = conversation.isNotEmpty() || e.getBoolean("android.isGroupConversation")
  if (group && !groups) return emptyList()
  val self = field(Notification.EXTRA_SELF_DISPLAY_NAME)
  val own = if (Build.VERSION.SDK_INT >= 28) e.getParcelable<android.app.Person>(Notification.EXTRA_MESSAGING_PERSON) else null
  return messages.takeLast(25).mapNotNull { raw ->
    val msg = raw as? Bundle ?: return@mapNotNull null
    val person = if (Build.VERSION.SDK_INT >= 28) msg.getParcelable<android.app.Person>("sender_person") else null
    val from = (person?.name ?: msg.getCharSequence("sender"))?.toString()?.trim().orEmpty()
    val body = msg.getCharSequence("text")?.toString().orEmpty()
    if (from.isBlank() || from == self || from == own?.name?.toString() || body.isBlank() ||
      (person?.key != null && person.key == own?.key) || (person?.uri != null && person.uri == own?.uri)
    ) return@mapNotNull null
    Incoming(key, packageName, conversation.ifBlank { from }, from, body, msg.getLong("time"), group)
  }
}

internal fun StatusBarNotification.replyAction() = notification.actions?.firstOrNull { action ->
  action.actionIntent?.creatorPackage == packageName &&
    action.remoteInputs?.count { it.allowFreeFormInput } == 1 &&
    (Build.VERSION.SDK_INT < 28 || action.semanticAction == Notification.Action.SEMANTIC_ACTION_REPLY ||
      action.semanticAction == Notification.Action.SEMANTIC_ACTION_NONE)
}

internal fun PhoneNotifications.dispatch(action: Notification.Action, text: String): String {
  val input = requireNotNull(action.remoteInputs).single { it.allowFreeFormInput }
  val result = Intent().addFlags(Intent.FLAG_RECEIVER_FOREGROUND)
  RemoteInput.addResultsToIntent(arrayOf(input), result, Bundle().apply { putCharSequence(input.resultKey, text) })
  requireNotNull(action.actionIntent).send(this, 0, result)
  return "Reply handed to the app. Delivery unverified. Do not retry."
}
