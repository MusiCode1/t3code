package expo.modules.t3accesshandoff

import org.junit.Assert.assertEquals
import org.junit.Test

class GatewayWebViewNavigationTest {
  @Test
  fun boundPreviewWaitsForAttachmentAndTheMountingTurn() {
    assertEquals(GatewayWebViewNavigation.WAIT_FOR_ATTACH, decide(attached = false))
    assertEquals(GatewayWebViewNavigation.WAIT_FOR_MOUNT, decide())
    assertEquals(GatewayWebViewNavigation.LOAD, decide(mountTurnFinished = true))
  }

  @Test
  fun replacementAndTeardownInvalidatePendingNavigation() {
    assertEquals(GatewayWebViewNavigation.DROP, decide(current = false, mountTurnFinished = true))
    assertEquals(GatewayWebViewNavigation.DROP, decide(destroyed = true, mountTurnFinished = true))
    assertEquals(GatewayWebViewNavigation.DROP, decide(destroyed = true, waitsForMount = false))
  }

  @Test
  fun detachmentAfterPostingWaitsForANewAttachment() {
    assertEquals(
      GatewayWebViewNavigation.WAIT_FOR_ATTACH,
      decide(attached = false, mountTurnFinished = true),
    )
  }

  @Test
  fun unboundSourcesLoadWithoutAnAttachmentBarrier() {
    assertEquals(GatewayWebViewNavigation.LOAD, decide(waitsForMount = false, attached = false))
  }

  private fun decide(
    destroyed: Boolean = false,
    current: Boolean = true,
    waitsForMount: Boolean = true,
    attached: Boolean = true,
    mountTurnFinished: Boolean = false,
  ) = decideGatewayWebViewNavigation(destroyed, current, waitsForMount, attached, mountTurnFinished)
}
