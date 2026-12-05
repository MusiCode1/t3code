package expo.modules.t3accesshandoff

import android.net.Uri
import android.util.Base64
import android.webkit.CookieManager
import com.facebook.react.modules.network.OkHttpClientProvider
import com.facebook.react.modules.websocket.WebSocketModule
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.SecureRandom
import java.security.spec.ECGenParameterSpec
import java.security.spec.X509EncodedKeySpec
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl

class T3AccessHandoffModule : Module() {
  private data class AccessToken(val value: String, val expiresAt: Double)
  private val accessTokens = ConcurrentHashMap<String, AccessToken>()
  private var pending: Pair<String, KeyPair>? = null

  override fun definition() = ModuleDefinition {
    Name("T3AccessHandoff")

    OnCreate {
      val context = appContext.reactContext?.applicationContext
      // Image loaders use their own OkHttp client. Decide at each hop using the original origin
      // and the request's actual destination, so a redirect cannot carry the Access credential.
      OkHttpClientProvider.setOkHttpClientFactory {
        val client = context?.let { OkHttpClientProvider.createClientBuilder(it) }
          ?: OkHttpClientProvider.createClientBuilder()
        client.addNetworkInterceptor { chain ->
            val request = chain.request()
            val originalOrigin = origin(chain.call().request().url)
            val token = accessTokens[originalOrigin]
            val sameOrigin = origin(request.url) == originalOrigin
            if (sameOrigin && token == null) {
              chain.proceed(request)
            } else {
              val builder = request.newBuilder().removeHeader(accessHeader)
              if (sameOrigin && token != null && token.expiresAt > System.currentTimeMillis()) {
                builder.header(accessHeader, token.value)
              }
              chain.proceed(builder.build())
            }
          }
          .build()
      }
      // OkHttp can otherwise copy custom handshake headers to a redirected connection.
      WebSocketModule.setCustomClientBuilder { builder ->
        builder.followRedirects(false).followSslRedirects(false)
      }
    }

    Function("setTransportToken") { url: String, token: String?, expiresAt: Double ->
      val target = url.toHttpUrl()
      require(target.isHttps && target.username.isEmpty() && target.password.isEmpty())
      require(token == null || token.matches(Regex("[A-Za-z0-9._-]+")))
      val key = origin(target)
      if (token == null) accessTokens.remove(key) else accessTokens[key] = AccessToken(token, expiresAt)
      Unit
    }

    Function("start") {
      val keys = KeyPairGenerator.getInstance("EC").apply {
        initialize(ECGenParameterSpec("secp256r1"))
      }.generateKeyPair()
      val state = encode(ByteArray(32).also { SecureRandom().nextBytes(it) })
      pending = state to keys
      mapOf("state" to state, "pub" to encode(keys.public.encoded))
    }

    Function("cancel") {
      pending = null
    }

    Function("decrypt") { state: String, payload: String ->
      val session = requireNotNull(pending)
      pending = null
      require(session.first == state && payload.length <= 32768)
      val parts = payload.split(".")
      require(parts.size == 3)
      val sender = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(decode(parts[0])))
      val agreement = KeyAgreement.getInstance("ECDH")
      agreement.init(session.second.private)
      agreement.doPhase(sender, true)
      val salt = state.toByteArray(Charsets.UTF_8)
      val prk = hmac(salt, agreement.generateSecret())
      val key = hmac(prk, "t3-access-handoff-v1".toByteArray(Charsets.UTF_8) + byteArrayOf(1))
      val iv = decode(parts[1])
      require(iv.size == 12)
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
      cipher.updateAAD(salt)
      cipher.doFinal(decode(parts[2])).toString(Charsets.UTF_8)
    }

    AsyncFunction("setWebViewCookie") { origin: String, token: String?, expiresAt: Double, promise: Promise ->
      val url = Uri.parse(origin)
      require(url.scheme == "https" && url.host != null && url.encodedUserInfo == null)
      require(token == null || token.matches(Regex("[A-Za-z0-9._-]+")))
      val seconds = ((expiresAt - System.currentTimeMillis()) / 1000).toLong().coerceAtLeast(0)
      val maxAge = if (token == null) 0 else seconds
      CookieManager.getInstance().setCookie(
        origin,
        "CF_Authorization=${token.orEmpty()}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=$maxAge",
      ) { success ->
        if (success) promise.resolve(null)
        else promise.reject("ERR_ACCESS_COOKIE", "Could not set the WebView cookie", null)
      }
    }.runOnQueue(Queues.MAIN)
  }

  private fun origin(url: HttpUrl): String =
    url.newBuilder().encodedPath("/").query(null).fragment(null).build().toString()

  private fun hmac(key: ByteArray, bytes: ByteArray): ByteArray =
    Mac.getInstance("HmacSHA256").apply {
      init(SecretKeySpec(key, "HmacSHA256"))
    }.doFinal(bytes)

  private fun encode(bytes: ByteArray): String = Base64.encodeToString(bytes, base64Flags)
  private fun decode(text: String): ByteArray = Base64.decode(text, base64Flags)

  private companion object {
    const val accessHeader = "cf-access-token"
    const val base64Flags = Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP
  }
}
