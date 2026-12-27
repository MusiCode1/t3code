package expo.modules.t3voiceoverlay

import android.content.Context
import android.net.Uri
import java.io.File
import java.util.UUID
import org.json.JSONObject

/** A completed recording can precede both the server connection and the thread ID. */
internal object AssistantInbox {
  private val held = mutableSetOf<File>()
  private fun prefix(project: String) = "inbox-" + UUID.nameUUIDFromBytes(project.toByteArray()) + "-"
  private fun manifest(file: File) = File(file.parentFile, file.nameWithoutExtension + ".json")

  @Synchronized fun stage(context: Context, project: String, file: File, wakeWord: String): File {
    require(project.isNotEmpty())
    val directory = File(context.filesDir, "voice-recordings")
    directory.mkdirs()
    val staged = File(directory, prefix(project) + UUID.randomUUID() + ".wav")
    val metadata = JSONObject().put("state", "unassigned").put("project", project)
      .put("wakeWord", wakeWord).put("uri", Uri.fromFile(staged).toString()).put("startedAt", file.lastModified())
      .put("durationMs", (file.length() - 44L) / 32L)
    // Publish the WAV last. A process killed during a later move leaves the thread manifest
    // pointing at either the original URI or the new file, as in ordinary saved recordings.
    manifest(staged).writeText(metadata.toString())
    if (!file.renameTo(staged)) {
      manifest(staged).delete()
      error("Could not save recording")
    }
    held.removeAll { !it.exists() }
    held.add(staged)
    return staged
  }

  @Synchronized fun release(file: File?) {
    if (file != null) held.remove(file)
  }

  @Synchronized fun discard(file: File) {
    held.remove(file)
    file.delete()
    manifest(file).delete()
  }

  @Synchronized fun recover(context: Context, project: String): List<String> {
    val prefix = prefix(project)
    return File(context.filesDir, "voice-recordings").listFiles().orEmpty()
      .filter { it.name.startsWith(prefix) && it.extension == "wav" && it !in held }
      .sortedBy { it.lastModified() }
      .map { Uri.fromFile(it).toString() }
  }
}
