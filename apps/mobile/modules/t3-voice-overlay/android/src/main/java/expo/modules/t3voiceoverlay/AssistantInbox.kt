package expo.modules.t3voiceoverlay

import java.io.File
import java.net.URI
import java.util.UUID
import org.json.JSONObject

internal val assistantInbox = AssistantInbox()

/** The receipt outlives the writer, the React root, and a move to the saved filename. */
internal class AssistantInbox {
  class Entry(val file: File, val receipt: File, val data: JSONObject) {
    val id: String = data.getString("id")
    val token = UUID.randomUUID().toString()
    var owner: Bridge? = null
    fun persist() {
      val temp = File(receipt.parentFile, receipt.name + ".tmp")
      temp.outputStream().use {
        it.write(data.toString().toByteArray())
        it.fd.sync()
      }
      check(temp.renameTo(receipt))
    }

    fun stage(audio: File): File {
      data.put("durationMs", (audio.length() - 44L) / 32L)
      persist()
      return audio
    }
  }

  private val held = mutableMapOf<String, Entry>()
  private fun directory(root: File) = File(root, "voice-recordings")

  @Synchronized fun begin(
    root: File, project: String?, wakeWord: String?, pcm: Boolean,
    environmentId: String? = null, threadId: String? = null,
  ): Entry {
    val key = project?.takeIf { it.isNotBlank() }
    require(key != null || (!environmentId.isNullOrBlank() && !threadId.isNullOrBlank()))
    val dir = directory(root)
    dir.mkdirs()
    val id = UUID.randomUUID().toString()
    val data = JSONObject().put("id", id).put("project", key).put("wakeWord", wakeWord)
      .put("environmentId", environmentId).put("threadId", threadId).put("pcm", pcm)
      .put("startedAt", System.currentTimeMillis()).put("commandId", UUID.randomUUID().toString())
      .put("messageId", UUID.randomUUID().toString())
    val entry = Entry(File(dir, "inbox-$id.wav"), File(dir, "inbox-$id.json"), data)
    entry.persist()
    held[id] = entry
    return entry
  }

  @Synchronized fun release(entry: Entry?, discard: Boolean = false) {
    if (entry == null || held[entry.id] !== entry || entry.owner != null) return
    held.remove(entry.id)
    if (discard || !entry.file.exists()) {
      if (!entry.file.exists() || entry.file.delete()) entry.receipt.delete()
    }
  }

  private fun restore(receipt: File, project: String?): Entry? {
    val data = JSONObject(receipt.readText())
    if (project == null) {
      if (data.optString("environmentId").isBlank() || data.optString("threadId").isBlank()) return null
    } else if (project.isBlank() || data.optString("project") != project) return null
    // Older inbox filenames end with a random UUID and have no delivery IDs.
    val id = UUID.fromString(receipt.nameWithoutExtension.takeLast(36)).toString()
    if (id in held) return null
    if (!data.has("id")) {
      data.put("id", id)
      for (key in listOf("messageId", "commandId"))
        data.put(key, UUID.nameUUIDFromBytes("$id:$key".toByteArray()).toString())
    }
    require(data.getString("id") == id)
    val source = File(receipt.parentFile, receipt.nameWithoutExtension + ".wav")
    val file = if (source.exists()) source else File(receipt.parentFile, "$id.wav")
    if (!file.exists()) return null
    val pcm = data.optBoolean("pcm")
    if (!AssistantWav.valid(file, limited = !pcm && data.has("pcm"))) {
      if (!pcm) return null
      AssistantWav.repair(file)
    }
    return Entry(file, receipt, data)
  }

  inner class Bridge {
    private var closed = false

    fun offer(entry: Entry): Map<String, Any>? = synchronized(this@AssistantInbox) {
      if (closed) {
        release(entry)
        return null
      }
      if (held[entry.id] !== entry || entry.owner != null) return null
      val data = entry.data
      val payload = mutableMapOf<String, Any>(
        "id" to entry.id, "token" to entry.token,
        "uri" to URI("file", "", entry.file.absolutePath, null).toASCIIString(),
        "commandId" to data.getString("commandId"), "messageId" to data.getString("messageId"),
        "startedAt" to data.getLong("startedAt").toDouble(),
        "durationMs" to ((entry.file.length() - 44L) / 32L).toDouble(),
        "wakeWord" to data.optString("wakeWord"),
      )
      payload["assistant"] = data.has("wakeWord") || data.has("project")
      if (data.has("threadId")) payload["target"] = mapOf(
        "environmentId" to data.getString("environmentId"), "threadId" to data.getString("threadId"))
      if (data.has("project")) payload["project"] = data.getString("project")
      entry.owner = this
      payload
    }

    fun recover(root: File, project: String?) = synchronized(this@AssistantInbox) {
      directory(root).listFiles().orEmpty()
        .filter { it.name.startsWith("inbox-") && it.extension == "json" }
        .sortedBy { it.lastModified() }
        .mapNotNull { receipt ->
          runCatching {
            val entry = restore(receipt, project) ?: return@runCatching null
            held[entry.id] = entry
            try {
              offer(entry)
            } finally {
              if (entry.owner == null) release(entry)
            }
          }.getOrNull()
        }
    }

    fun finish(id: String, token: String, adopted: Boolean): Boolean = synchronized(this@AssistantInbox) {
      val entry = held[id] ?: return false
      if (entry.owner !== this || entry.token != token) return false
      held.remove(id)
      if (adopted) entry.receipt.delete()
      true
    }

    fun close() = synchronized(this@AssistantInbox) {
      closed = true
      held.values.removeAll { it.owner === this }
    }
  }
}
