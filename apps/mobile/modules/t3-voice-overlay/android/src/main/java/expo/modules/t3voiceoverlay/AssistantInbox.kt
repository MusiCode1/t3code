package expo.modules.t3voiceoverlay

import android.content.Context
import android.net.Uri
import java.io.File
import java.util.UUID

/** Completed audio without a thread yet. Only the live process knows which files are still in use. */
internal object AssistantInbox {
  private val held = mutableSetOf<File>()

  private fun directory(context: Context, project: String) =
    File(context.filesDir, "voice-recordings/inbox/" + UUID.nameUUIDFromBytes(project.toByteArray()))

  @Synchronized fun stage(context: Context, project: String, file: File): File {
    require(project.isNotEmpty())
    val directory = directory(context, project)
    directory.mkdirs()
    val staged = File(directory, file.name)
    check(file.renameTo(staged))
    held.removeAll { !it.exists() }
    held.add(staged)
    return staged
  }

  @Synchronized fun release(file: File?) {
    if (file != null) held.remove(file)
  }

  @Synchronized fun recover(context: Context, project: String): List<String> {
    held.removeAll { !it.exists() }
    return directory(context, project).listFiles().orEmpty()
      .filter { it.extension == "wav" && it !in held }
      .sortedBy { it.lastModified() }
      .map { Uri.fromFile(it).toString() }
  }
}
