package expo.modules.t3accesshandoff

import com.facebook.react.modules.network.OkHttpClientProvider
import okhttp3.EventListener
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertSame
import org.junit.Test

class GatewayOkHttpTest {
  private val gatewayInterceptor = Interceptor { it.proceed(it.request()) }
  private val metricsInterceptor = Interceptor { it.proceed(it.request()) }
  private val metricsListener = EventListener.Factory { EventListener.NONE }

  @After
  fun resetProvider() {
    OkHttpClientProvider.setOkHttpClientFactory(null)
    // RN does not expose a cache reset for tests.
    OkHttpClientProvider::class.java.getDeclaredField("client").apply {
      isAccessible = true
      set(null, null)
    }
  }

  @Test
  fun wrapsTheLastLifecycleFactoryAndRebuildsTheCachedClient() {
    OkHttpClientProvider.setOkHttpClientFactory { OkHttpClient() }
    val early = OkHttpClientProvider.getOkHttpClient()
    val metricsClient = OkHttpClientProvider.createClientBuilder()
      .addInterceptor(metricsInterceptor)
      .eventListenerFactory(metricsListener)
      .build()
    // A competing listener registers its factory after another listener ran.
    OkHttpClientProvider.setOkHttpClientFactory { metricsClient }

    GatewayOkHttp.install(defaultClient = { error("Expected the competing factory") }, decorate = ::decorate)

    val cached = OkHttpClientProvider.getOkHttpClient()
    assertNotSame(early, cached)
    assertSame(cached, OkHttpClientProvider.getOkHttpClient())
    for (client in listOf(cached, OkHttpClientProvider.createClient())) {
      assertEquals(listOf(gatewayInterceptor), client.networkInterceptors)
      assertEquals(listOf(metricsInterceptor), client.interceptors)
      assertSame(metricsListener, client.eventListenerFactory)
      assertSame(metricsClient.cookieJar, client.cookieJar)
    }
  }

  @Test
  fun preservesCachedClientSettingsWhenNoFactoryIsInstalled() {
    val early = OkHttpClientProvider.getOkHttpClient()
    GatewayOkHttp.install(defaultClient = { early }, decorate = ::decorate)
    val cached = OkHttpClientProvider.getOkHttpClient()
    assertNotSame(early, cached)
    assertSame(early.cookieJar, cached.cookieJar)
    assertEquals(listOf(gatewayInterceptor), cached.networkInterceptors)
    assertEquals(listOf(gatewayInterceptor), OkHttpClientProvider.createClient().networkInterceptors)
  }

  private fun decorate(client: OkHttpClient): OkHttpClient =
    client.newBuilder().addNetworkInterceptor(gatewayInterceptor).build()
}
