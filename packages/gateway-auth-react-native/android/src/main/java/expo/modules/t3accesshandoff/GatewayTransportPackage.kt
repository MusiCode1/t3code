package expo.modules.t3accesshandoff

import android.app.Activity
import android.app.Application
import android.content.Context
import android.util.Log
import com.facebook.react.modules.network.OkHttpClientProvider
import com.facebook.react.modules.websocket.WebSocketModule
import com.reactnativecommunity.webview.RNCWebViewClient
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener
import java.util.concurrent.ConcurrentHashMap
import okhttp3.HttpUrl

class GatewayTransportPackage : Package {
  companion object {
    @JvmStatic
    fun installTransport(application: Application) {
      GatewayTransport.install(application)
    }
  }

  override fun createReactActivityLifecycleListeners(context: Context): List<ReactActivityLifecycleListener> =
    listOf(object : ReactActivityLifecycleListener {
      override fun onResume(activity: Activity) {
        GatewayTransport.certificates?.clearWebViewSelection("resume")
      }
    })
}

internal object GatewayTransport {
  private data class AccessToken(val value: String, val expiresAt: Double)
  private val accessTokens = ConcurrentHashMap<String, AccessToken>()
  internal const val accessHeader = "cf-access-token"

  @Volatile
  var certificates: GatewayClientCertificates? = null
    private set

  fun install(application: Application) {
    val clientCertificates = GatewayClientCertificates(application)
    certificates = clientCertificates
    val cache by lazy { OkHttpClientProvider.createClientBuilder(application).build().cache }
    GatewayOkHttp.install(
      defaultClient = { OkHttpClientProvider.createClientBuilder().cache(cache).build() },
    ) { client ->
      val builder = client.newBuilder().addNetworkInterceptor { chain ->
        val request = chain.request()
        val originalOrigin = origin(chain.call().request().url)
        val token = accessTokens[originalOrigin]
        val sameOrigin = origin(request.url) == originalOrigin
        if (sameOrigin && token == null) {
          chain.proceed(request)
        } else {
          val authorized = request.newBuilder().removeHeader(accessHeader)
          if (sameOrigin && token != null && token.expiresAt > System.currentTimeMillis()) {
            authorized.header(accessHeader, token.value)
          }
          chain.proceed(authorized.build())
        }
      }
      clientCertificates.configure(builder)
      builder.build().also(clientCertificates::track)
    }
    WebSocketModule.setCustomClientBuilder { builder ->
      // OkHttp can copy custom handshake headers onto redirected requests.
      builder.followRedirects(false).followSslRedirects(false)
    }
    RNCWebViewClient.setGatewayHooks(GatewayWebViewAdapter(clientCertificates))
    Log.i("T3GatewayTransport", "Gateway client certificates installed in the final OkHttp factory")
  }

  fun setToken(url: HttpUrl, token: String?, expiresAt: Double) {
    val key = origin(url)
    if (token == null) accessTokens.remove(key) else accessTokens[key] = AccessToken(token, expiresAt)
  }

  private fun origin(url: HttpUrl): String =
    url.newBuilder().encodedPath("/").query(null).fragment(null).build().toString()
}
