package expo.modules.t3accesshandoff

import android.app.Activity
import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.security.KeyChain
import android.webkit.ClientCertRequest
import android.webkit.WebView
import java.util.Collections
import java.util.WeakHashMap
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import javax.net.ssl.HostnameVerifier
import okhttp3.ConnectionPool
import okhttp3.Dispatcher
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONException

internal class GatewayClientCertificates(private val context: Context) {
  private val preferences = context.getSharedPreferences("t3.gateway-client-certificates", Context.MODE_PRIVATE)
  private class Binding(val alias: String, val issuerFingerprint: String)
  private val bindings = ConcurrentHashMap<GatewayOrigin, Binding>().apply {
    for ((url, value) in preferences.all) {
      val origin = GatewayOrigin.fromUrl(url)?.takeIf { it.url == url } ?: continue
      val binding = readBinding(value as? String ?: continue) ?: continue
      put(origin, binding)
    }
  }
  private val executor = Executors.newSingleThreadExecutor()
  private val main = Handler(Looper.getMainLooper())
  private val pools = Collections.synchronizedSet(Collections.newSetFromMap(WeakHashMap<ConnectionPool, Boolean>()))
  private val dispatchers = Collections.synchronizedSet(Collections.newSetFromMap(WeakHashMap<Dispatcher, Boolean>()))
  private class Choice(val origin: GatewayOrigin)
  private var choice: Choice? = null
  private var webViewExpiresAt = Long.MAX_VALUE
  private val clearExpiredWebViewSelection = Runnable { clearWebViewSelection() }

  private val platformClient = OkHttpClient()
  private val trustManager = checkNotNull(platformClient.x509TrustManager)
  private val socketFactory = GatewayClientSocketFactory(
    platformClient.sslSocketFactory,
    trustManager,
    ::loadIdentity,
  )
  // OkHttp can otherwise reuse an authenticated HTTP/2 connection for another hostname.
  private val hostnameVerifier = HostnameVerifier(platformClient.hostnameVerifier::verify)

  fun configure(builder: OkHttpClient.Builder) {
    builder.sslSocketFactory(socketFactory, trustManager).hostnameVerifier(hostnameVerifier)
  }

  fun track(client: OkHttpClient) {
    pools.add(client.connectionPool)
    dispatchers.add(client.dispatcher)
  }

  fun hasBinding(url: String): Boolean {
    val origin = GatewayOrigin.fromUrl(url) ?: return false
    return bindings.containsKey(origin)
  }

  fun choose(activity: Activity, url: String, replace: Boolean, complete: (Boolean) -> Unit) {
    val origin = GatewayOrigin.fromUrl(url)
    if (origin == null || choice != null) {
      complete(false)
      return
    }

    val pending = Choice(origin)
    choice = pending
    executor.execute {
      val existing = !replace && loadIdentity(origin) != null
      main.post {
        if (choice !== pending) {
          complete(false)
        } else if (existing) {
          choice = null
          complete(true)
        } else if (activity.isFinishing || activity.isDestroyed) {
          choice = null
          complete(false)
        } else {
          try {
            KeyChain.choosePrivateKeyAlias(
              activity,
              { alias ->
                executor.execute {
                  val selected = alias?.let { loadIdentity(it) }
                  main.post {
                    if (choice !== pending) {
                      complete(false)
                    } else {
                      choice = null
                      if (alias != null && selected != null) {
                        val binding = Binding(alias, selected.issuerFingerprint)
                        bindings[origin] = binding
                        val encoded = JSONArray().put(binding.alias).put(binding.issuerFingerprint).toString()
                        preferences.edit().putString(origin.url, encoded).apply()
                        refreshConnections(origin) { complete(true) }
                      } else {
                        complete(false)
                      }
                    }
                  }
                }
              },
              arrayOf("RSA", "EC"),
              null,
              Uri.parse(origin.url),
              bindings[origin]?.alias,
            )
          } catch (_: RuntimeException) {
            choice = null
            complete(false)
          }
        }
      }
    }
  }

  fun forget(url: String, complete: () -> Unit) {
    val origin = GatewayOrigin.fromUrl(url)
    if (origin == null) {
      complete()
      return
    }
    if (choice?.origin == origin) choice = null
    if (bindings.remove(origin) != null) {
      preferences.edit().remove(origin.url).apply()
      refreshConnections(origin, complete)
    } else {
      complete()
    }
  }

  private fun refreshConnections(origin: GatewayOrigin, complete: () -> Unit) {
    // A healthy socket can keep using its original TLS identity until its call ends.
    val active = synchronized(dispatchers) { dispatchers.flatMap { it.runningCalls() } }
    active.filter { GatewayOrigin.fromUrl(it.request().url.toString()) == origin }.forEach { it.cancel() }
    synchronized(pools) { pools.forEach(ConnectionPool::evictAll) }
    clearWebViewSelection(complete)
  }

  fun clearWebViewSelection(complete: () -> Unit = {}) {
    if (webViewExpiresAt == Long.MAX_VALUE) {
      complete()
      return
    }
    webViewExpiresAt = Long.MAX_VALUE
    main.removeCallbacks(clearExpiredWebViewSelection)
    try {
      WebView.clearClientCertPreferences { complete() }
    } catch (_: RuntimeException) {
      complete()
    }
  }

  fun onWebViewRequest(request: ClientCertRequest) {
    val origin = GatewayOrigin.fromPeer(request.host, request.port)
    val binding = origin?.let(bindings::get)
    if (origin == null || binding == null) {
      request.ignore()
      return
    }
    val keyTypes = request.keyTypes
    val principals = request.principals
    executor.execute {
      val identity = loadIdentity(binding)
      main.post {
        if (identity == null || bindings[origin] !== binding || !identity.matches(keyTypes, principals)) {
          request.ignore()
        } else {
          request.proceed(identity.key, identity.chain)
          // Chromium remembers proceed() for the lifetime of the app unless we clear it.
          if (identity.expiresAt < webViewExpiresAt) {
            webViewExpiresAt = identity.expiresAt
            main.removeCallbacks(clearExpiredWebViewSelection)
            val remaining = (identity.expiresAt - System.currentTimeMillis()).coerceAtLeast(0)
            main.postDelayed(clearExpiredWebViewSelection, remaining)
          }
        }
      }
    }
  }

  private fun loadIdentity(origin: GatewayOrigin): ClientIdentity? {
    val binding = bindings[origin] ?: return null
    return loadIdentity(binding)?.takeIf { bindings[origin] === binding }
  }

  private fun loadIdentity(binding: Binding): ClientIdentity? =
    loadIdentity(binding.alias)?.takeIf { it.issuerFingerprint == binding.issuerFingerprint }

  private fun loadIdentity(alias: String): ClientIdentity? {
    return try {
      val key = KeyChain.getPrivateKey(context, alias) ?: return null
      val chain = KeyChain.getCertificateChain(context, alias) ?: return null
      ClientIdentity.fromChain(key, chain)
    } catch (_: InterruptedException) {
      Thread.currentThread().interrupt()
      null
    } catch (_: Exception) {
      null
    }
  }

  private fun readBinding(value: String): Binding? {
    return try {
      val fields = JSONArray(value)
      val alias = fields.opt(0) as? String ?: return null
      val fingerprint = fields.opt(1) as? String ?: return null
      if (alias.isBlank() || !fingerprint.matches(Regex("[0-9a-f]{64}"))) return null
      Binding(alias, fingerprint)
    } catch (_: JSONException) {
      null
    }
  }
}

@ConsistentCopyVisibility
internal data class GatewayOrigin private constructor(val host: String, val port: Int) {
  val url: String
    get() = HttpUrl.Builder().scheme("https").host(host).port(port).build().toString().dropLast(1)

  companion object {
    fun fromUrl(url: String): GatewayOrigin? {
      val parsed = url.toHttpUrlOrNull() ?: return null
      if (!parsed.isHttps || parsed.encodedUsername.isNotEmpty() || parsed.encodedPassword.isNotEmpty()) {
        return null
      }
      return GatewayOrigin(parsed.host, parsed.port)
    }

    fun fromPeer(host: String?, port: Int): GatewayOrigin? {
      if (host == null || port !in 1..65535) return null
      return try {
        val canonicalHost = HttpUrl.Builder().scheme("https").host(host).build().host
        GatewayOrigin(canonicalHost, port)
      } catch (_: IllegalArgumentException) {
        null
      }
    }
  }
}
