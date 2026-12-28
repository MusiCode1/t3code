package expo.modules.t3voiceoverlay

import java.io.File
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AssistantAudioTest {
  @get:Rule val folder = TemporaryFolder()

  private fun capture(file: File, failRead: Boolean, stage: (File) -> File): File? {
    var read = false
    return AssistantWav.capture(file, { read && !failRead }, { block ->
      if (read) -3 else {
        read = true
        block[0] = 123
        1
      }
    }, { _, _ -> }, stage)
  }

  @Test fun failedReadKeepsCompleteSamples() {
    val file = folder.newFile()
    assertNull(capture(file, true) { it })
    assertEquals(46L, file.length())
    assertTrue(AssistantWav.valid(file))
    assertEquals(123, file.readBytes()[44].toInt())
  }

  @Test fun failedManifestKeepsWav() {
    val file = folder.newFile()
    assertNull(capture(file, false) { error("disk full") })
    assertTrue(AssistantWav.valid(file))
  }

  @Test fun failedCopyManifestKeepsValidatedAudio() {
    val source = folder.newFile()
    assertEquals(source, capture(source, false) { it })
    val file = folder.newFile()
    assertNull(AssistantWav.copy(file, { source.inputStream() }) { error("disk full") })
    assertArrayEquals(source.readBytes(), file.readBytes())
  }

  @Test fun writerAndAdoptionExcludeScansUntilRelease() {
    val inbox = AssistantInbox()
    val bridge = inbox.Bridge()
    val entry = inbox.begin(folder.root, "project", "Hi", true)
    assertTrue(entry.receipt.isFile)
    assertFalse(entry.file.exists())
    capture(entry.file, false) {
      assertTrue(bridge.recover(folder.root, "project").isEmpty())
      entry.stage(it)
    }
    val first = bridge.offer(entry)!!
    assertTrue(bridge.recover(folder.root, "project").isEmpty())
    assertTrue(bridge.finish(entry.id, entry.token, false))
    val retry = bridge.recover(folder.root, "project").single()
    assertEquals(first["id"], retry["id"])
    assertEquals(first["commandId"], retry["commandId"])
    assertEquals("Hi", retry["wakeWord"])
    assertFalse(bridge.finish(entry.id, entry.token, true))
    assertTrue(bridge.recover(folder.root, "project").isEmpty())
    bridge.close()
    val next = inbox.Bridge()
    val last = next.recover(folder.root, "project").single()
    assertTrue(next.finish(entry.id, last["token"] as String, true))
    assertTrue(entry.file.isFile)
    assertFalse(entry.receipt.exists())
  }

  @Test fun restartRepairsOnlyOwnedPcmAndPreservesThread() {
    val inbox = AssistantInbox()
    val entry = inbox.begin(folder.root, "", "Hi", true, "env", "thread")
    entry.file.writeBytes(ByteArray(47))
    val external = inbox.begin(folder.root, "project", "", false)
    external.file.writeBytes(ByteArray(46))
    val restarted = AssistantInbox().Bridge()
    assertTrue(restarted.recover(folder.root, "project").isEmpty())
    assertArrayEquals(ByteArray(46), external.file.readBytes())
    val retry = restarted.recover(folder.root, null).single()
    assertEquals(mapOf("environmentId" to "env", "threadId" to "thread"), retry["target"])
    assertEquals(entry.id, retry["id"])
    assertTrue(AssistantWav.valid(entry.file))
    assertEquals(46L, entry.file.length())
    assertTrue(restarted.recover(folder.root, null).isEmpty())
  }

  @Test fun cancelledRequestSettlesWaitersAndDoesNotConsumeNewTake() {
    val delivery = AssistantHandoff()
    val results = mutableListOf<String?>()
    delivery.begin(1, null)
    delivery.await(1) { results.add(it?.id) }
    delivery.end()
    delivery.await(1) { results.add(it?.id) }
    val entry = AssistantInbox().begin(folder.root, "p", "", true)
    delivery.begin(2, null)
    delivery.await(2) { results.add(it?.id) }
    assertFalse(delivery.captured(1, entry))
    assertTrue(delivery.captured(2, entry))
    delivery.await(2) { results.add(it?.id) }
    assertEquals(listOf(null, null, entry.id, null), results)
  }

  @Test fun closingKeepsAudioButExplicitCancelDeletesIt() {
    val inbox = AssistantInbox()
    val bridge = inbox.Bridge()
    for (discard in listOf(false, true)) {
      val entry = inbox.begin(folder.root, "project", "", true)
      capture(entry.file, false, entry::stage)
      inbox.release(entry, discard)
      assertEquals(!discard, entry.file.exists())
      assertEquals(!discard, entry.receipt.exists())
      assertEquals(if (discard) 0 else 1, bridge.recover(folder.root, "project").size)
    }
  }

  @Test fun rejectsMissingDestinationBeforeAudio() {
    assertThrows(IllegalArgumentException::class.java) {
      AssistantInbox().begin(folder.root, " ", "", true)
    }
    assertTrue(folder.root.listFiles()!!.isEmpty())
  }

  @Test fun failedReceiptUpdateCanBeRecoveredTwiceAcrossRestartAndMove() {
    val inbox = AssistantInbox()
    val entry = inbox.begin(folder.root, "project", "Hi", true)
    val original = entry.receipt.readText()
    val temp = File(entry.receipt.parentFile, entry.receipt.name + ".tmp")
    assertTrue(temp.mkdir())
    assertNull(capture(entry.file, false, entry::stage))
    assertEquals(original, entry.receipt.readText())
    inbox.release(entry)
    val bridge = inbox.Bridge()
    assertTrue(bridge.recover(folder.root, "other").isEmpty())
    val retry = bridge.recover(folder.root, "project").single()
    val moved = File(entry.file.parentFile, entry.id + ".wav")
    assertTrue(entry.file.renameTo(moved))
    val restarted = AssistantInbox().Bridge()
    val recovered = restarted.recover(folder.root, "project").single()
    assertEquals(retry["id"], recovered["id"])
    assertEquals(retry["messageId"], recovered["messageId"])
    assertEquals(retry["commandId"], recovered["commandId"])
    assertEquals(moved, File(java.net.URI(recovered["uri"] as String)))
    assertTrue(restarted.recover(folder.root, "project").isEmpty())
  }

  @Test fun legacyInboxRetainsIdentityAndRejectsBadExternalWav() {
    val dir = folder.newFolder("voice-recordings")
    val name = "inbox-" + java.util.UUID.randomUUID() + "-" + java.util.UUID.randomUUID()
    val file = File(dir, "$name.wav")
    capture(file, false) { it }
    File(dir, "$name.json").writeText("""{"project":"p","wakeWord":"Hi","startedAt":1}""")
    val first = AssistantInbox().Bridge().recover(folder.root, "p").single()
    val next = AssistantInbox().Bridge().recover(folder.root, "p").single()
    assertEquals("Hi", next["wakeWord"])
    assertEquals(first["commandId"], next["commandId"])
    val invalid = folder.newFile()
    assertNull(AssistantWav.copy(invalid, { ByteArray(46).inputStream() }) { it })
    assertFalse(invalid.exists())
  }
}
