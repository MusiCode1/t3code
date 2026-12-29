package expo.modules.audio

import org.junit.Assert.*
import org.junit.Test

class ReadAloudFocusTest {
  private var grants = 0
  private var releases = 0
  private var plays = 0
  private var blocked = 0
  private var denied = false
  private var timer: (() -> Unit)? = null
  private lateinit var listener: (ReadAloudFocus.Change) -> Unit
  private val focus = ReadAloudFocus(
    request = {
      listener = it
      if (denied) null else {
        grants++
        val release: () -> Unit = { releases++ }
        release
      }
    },
    schedule = { delay, task ->
      assertEquals(400L, delay)
      timer = task
      val cancel: () -> Unit = { timer = null }
      cancel
    },
    play = { plays++ }, pause = {}, blocked = { blocked++ }
  )

  @Test fun noFocusUntilReadyAndOneGrantAcrossShortGaps() {
    focus.update(false, false)
    assertEquals(0, grants)
    focus.update(true, false)
    focus.update(true, true)
    focus.update(false, false)
    val first = timer
    focus.update(false, false)
    assertSame(first, timer)
    focus.update(true, false)
    focus.update(true, true)
    assertNull(timer)
    assertEquals(1, grants)
    focus.update(false, false)
    timer!!()
    focus.stop()
    assertEquals(1, releases)
  }

  @Test fun manualPauseAndPermanentLossInvalidateGain() {
    focus.update(true, false)
    listener(ReadAloudFocus.Change.INTERRUPTED)
    focus.stop()
    listener(ReadAloudFocus.Change.GAIN)
    assertEquals(1, plays)
    focus.update(true, false)
    listener(ReadAloudFocus.Change.LOST)
    listener(ReadAloudFocus.Change.GAIN)
    assertEquals(2, plays)
    assertEquals(1, blocked)
    assertEquals(2, releases)
  }

  @Test fun refusalAndStalledStartDoNotLeakFocus() {
    denied = true
    focus.update(true, false)
    listener(ReadAloudFocus.Change.GAIN)
    assertEquals(0, plays)
    denied = false
    focus.update(true, false)
    timer!!()
    assertFalse(focus.held)
    assertEquals(2, blocked)
  }

  @Test fun recorderFailureAndCloseReleaseBeforeDelivery() {
    val events = mutableListOf<String>()
    val handoff = RecordingHandoff()
    var loss = {}
    fun request() = RecordingRequest { lost ->
      loss = lost
      events.add("focus")
      val release: () -> Unit = { events.add("release") }
      release
    }
    val recording = VoiceMessageFocus({ handoff.take(::request) }, { { events.add("inactive") } })
    runCatching { recording.start { error("start failed") } }
    handoff.reserve("speech", ::request)
    handoff.reserve("composer", ::request)
    events.add("speech stopped")
    recording.start { events.add("record") }
    handoff.cancel("speech")
    loss()
    loss()
    assertFalse(recording.held)
    assertFalse(events.contains("inactive"))
    recording.close()
    recording.close()
    events.add("transcribe")
    assertEquals(listOf("focus", "release", "focus", "speech stopped", "record", "release", "inactive", "transcribe"), events)
    recording.start { events.add("ordinary dictation") }
    recording.close()
    recording.close()
    assertEquals(listOf("focus", "ordinary dictation", "inactive", "release"), events.takeLast(4))
    handoff.reserve("cancel", ::request)
    handoff.cancel("cancel")
    handoff.cancel("cancel")
    assertEquals(listOf("focus", "release"), events.takeLast(2))
    val refused = VoiceMessageFocus({ RecordingRequest { null } }, { { events.add("inactive") } })
    refused.start { events.add("still recorded") }
    assertEquals("still recorded", events.last())
    refused.close()
    assertEquals("inactive", events.last())
  }
}
