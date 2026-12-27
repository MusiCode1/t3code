package expo.modules.t3voiceoverlay

import expo.modules.t3voiceoverlay.RecordPresses.Decision.*
import org.junit.Assert.*
import org.junit.Test

class RecordPressesTest {
  @Test fun preferSystemListenerOnlyDuringReadiness() {
    assertEquals("basic", RecordPresses.route(false, true, true))
    assertEquals("full", RecordPresses.route(true, true, true))
    assertEquals("screen", RecordPresses.route(true, false, true))
    assertEquals("basic", RecordPresses.route(true, false, false))
  }

  @Test fun duplicateSessionDeliveryAfterUpCannotFireAgain() {
    val keys = RecordPresses()
    assertEquals(FIRE, keys.decide(1, 85, 10, true, 0, true, accessibility = false))
    assertFalse(keys.pending)
    assertEquals(CONSUME, keys.decide(1, 85, 10, false, 0, false))
    assertEquals(CONSUME, keys.decide(1, 85, 10, true, 0, true))
    assertEquals(FIRE, keys.decide(1, 85, 11, true, 0, true))
  }

  @Test fun onlyAssignedDownFiresAndItsUpStaysOwned() {
    val keys = RecordPresses()
    assertEquals(PASS, keys.decide(1, 88, 1, true, 0, false))
    assertEquals(PASS, keys.decide(1, 88, 1, false, 0, true))
    assertEquals(PASS, keys.decide(1, 85, 2, true, 1, true))
    assertFalse(keys.pending)
    assertEquals(FIRE, keys.decide(1, 85, 3, true, 0, true))
    assertEquals(CONSUME, keys.decide(1, 85, 3, true, 0, true))
    assertEquals(CONSUME, keys.decide(1, 85, 3, true, 1, false))
    assertEquals(PASS, keys.decide(2, 85, 3, false, 0, false))
    assertTrue(keys.pending)
    assertEquals(CONSUME, keys.decide(1, 85, 3, false, 0, false))
    assertFalse(keys.pending)
    assertEquals(PASS, keys.decide(1, 85, 4, true, 0, false))
  }
}
