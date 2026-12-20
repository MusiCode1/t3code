package expo.modules.t3accesshandoff

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test

class GatewayOriginTest {
  @Test
  fun sameHostOnAnotherPortCannotUseTheEnrolledBinding() {
    val enrolled = checkNotNull(GatewayOrigin.fromUrl("https://gateway.example/path"))
    val matchingRequest = checkNotNull(GatewayOrigin.fromPeer("GATEWAY.EXAMPLE", 443))
    val otherPortRequest = checkNotNull(GatewayOrigin.fromPeer("gateway.example", 8443))
    val bindings = mapOf(enrolled to "fixture binding")

    assertEquals(enrolled, matchingRequest)
    assertEquals("fixture binding", bindings[matchingRequest])
    assertNotEquals(enrolled, otherPortRequest)
    assertNull(bindings[otherPortRequest])
    assertEquals(GatewayOrigin.fromUrl("https://gateway.example:8443"), otherPortRequest)
  }
}
