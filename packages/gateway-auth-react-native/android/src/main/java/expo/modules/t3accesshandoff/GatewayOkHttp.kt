package expo.modules.t3accesshandoff

import com.facebook.react.modules.network.OkHttpClientFactory
import com.facebook.react.modules.network.OkHttpClientProvider
import okhttp3.OkHttpClient

internal object GatewayOkHttp {
  // RN 0.88 has a public factory setter, but no factory getter or cached-client setter.
  // consumer-rules.pro keeps both fields available in the release build.
  fun install(defaultClient: () -> OkHttpClient, decorate: (OkHttpClient) -> OkHttpClient) {
    val provider = OkHttpClientProvider::class.java
    val factoryField = provider.getDeclaredField("factory").apply { isAccessible = true }
    val clientField = provider.getDeclaredField("client").apply { isAccessible = true }
    val baseFactory = factoryField.get(null) as OkHttpClientFactory?
    val cachedClient = clientField.get(null) as OkHttpClient?

    val gatewayFactory = OkHttpClientFactory {
      decorate(baseFactory?.createNewNetworkModuleClient() ?: defaultClient())
    }
    // A cached client may predate the final factory. Rebuild it from that factory
    // when present so WebSocket gets the final factory's settings as well.
    if (cachedClient != null) {
      val replacement = baseFactory?.let { gatewayFactory.createNewNetworkModuleClient() }
        ?: decorate(cachedClient)
      clientField.set(null, replacement)
    }
    OkHttpClientProvider.setOkHttpClientFactory(gatewayFactory)
    check(factoryField.get(null) === gatewayFactory)
  }
}
