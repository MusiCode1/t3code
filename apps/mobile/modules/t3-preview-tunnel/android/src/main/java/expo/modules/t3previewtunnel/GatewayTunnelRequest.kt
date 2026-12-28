package expo.modules.t3previewtunnel

import android.webkit.CookieManager
import com.facebook.react.modules.network.OkHttpClientProvider
import java.util.concurrent.TimeUnit
import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.Request
import okhttp3.WebSocket
import okhttp3.WebSocketListener

internal class GatewayTunnelRequest(private val handshakeTimeoutMs: Int) {
  // fork(gateway-auth): share the app's TLS policy while preserving the explicit tunnel cookie.
  private val client by lazy {
    OkHttpClientProvider.createClient().newBuilder()
      .cookieJar(CookieJar.NO_COOKIES)
      .cache(null)
      .connectTimeout(handshakeTimeoutMs.toLong(), TimeUnit.MILLISECONDS)
      .writeTimeout(handshakeTimeoutMs.toLong(), TimeUnit.MILLISECONDS)
      .readTimeout(0, TimeUnit.MILLISECONDS)
      .build()
  }
  private val accessClient by lazy {
    client.newBuilder().followRedirects(false).followSslRedirects(false).build()
  }

  fun open(url: HttpUrl, listener: WebSocketListener): WebSocket {
    val request = Request.Builder().url(url)
    val cookie = if (url.isHttps) {
      CookieManager.getInstance().getCookie(url.toString())
        ?.split(';')
        ?.firstOrNull { it.trimStart().startsWith("CF_Authorization=") }
        ?.trim()
    } else null
    if (cookie != null) request.header("Cookie", cookie)
    return (if (cookie == null) client else accessClient).newWebSocket(request.build(), listener)
  }
}
