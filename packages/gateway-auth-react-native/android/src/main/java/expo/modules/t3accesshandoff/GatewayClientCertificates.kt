package expo.modules.t3accesshandoff

import android.app.Activity
import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.security.KeyChain
import android.util.Base64
import android.webkit.ClientCertRequest
import android.webkit.WebView
import java.util.Collections
import java.util.WeakHashMap
import java.util.concurrent.Executors
import javax.net.ssl.HostnameVerifier
import okhttp3.ConnectionPool
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import org.json.JSONObject

internal class GatewayClientCertificates private constructor(
  private val context: Context,
  private val issuers: Map<GatewayOrigin, String>,
) {
  private val preferences = context.getSharedPreferences("t3.gateway-client-certificates", Context.MODE_PRIVATE)
  private val executor = Executors.newSingleThreadExecutor()
  private val main = Handler(Looper.getMainLooper())
  private val pools = Collections.synchronizedSet(Collections.newSetFromMap(WeakHashMap<ConnectionPool, Boolean>()))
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

  fun track(pool: ConnectionPool) {
    pools.add(pool)
  }

  fun hasBinding(url: String): Boolean {
    val origin = GatewayOrigin.fromUrl(url) ?: return false
    return origin in issuers && preferences.contains(origin.url)
  }

  fun choose(activity: Activity, url: String, replace: Boolean, complete: (Boolean) -> Unit) {
    val origin = GatewayOrigin.fromUrl(url)
    val issuer = origin?.let(issuers::get)
    if (origin == null || issuer == null || choice != null) {
      complete(false)
      return
    }

    val pending = Choice(origin)
    choice = pending
    executor.execute {
      val existing = loadIdentity(origin) != null
      main.post {
        if (choice !== pending) {
          complete(false)
        } else if (existing && !replace) {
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
                  val selected = alias != null && loadIdentity(alias, issuer) != null
                  main.post {
                    if (choice !== pending) {
                      complete(false)
                    } else {
                      choice = null
                      if (selected) {
                        preferences.edit().putString(origin.url, alias).apply()
                        refreshConnections { complete(true) }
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
              preferences.getString(origin.url, null),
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
    if (origin == null || origin !in issuers) {
      complete()
      return
    }
    if (choice?.origin == origin) choice = null
    if (preferences.contains(origin.url)) {
      preferences.edit().remove(origin.url).apply()
      refreshConnections(complete)
    } else {
      complete()
    }
  }

  private fun refreshConnections(complete: () -> Unit) {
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
    val issuer = origin?.let(issuers::get)
    val alias = origin?.let { preferences.getString(it.url, null) }
    if (origin == null || issuer == null || alias == null) {
      request.ignore()
      return
    }
    val keyTypes = request.keyTypes
    val principals = request.principals
    executor.execute {
      val identity = loadIdentity(alias, issuer)?.takeIf { it.matches(keyTypes, principals) }
      main.post {
        val expiresAt = identity?.chain?.minOf { it.notAfter.time }
        val now = System.currentTimeMillis()
        if (identity == null || expiresAt == null || expiresAt <= now ||
          preferences.getString(origin.url, null) != alias
        ) {
          request.ignore()
        } else {
          request.proceed(identity.key, identity.chain)
          // Chromium remembers proceed() for the lifetime of the app unless we clear it.
          if (expiresAt < webViewExpiresAt) {
            webViewExpiresAt = expiresAt
            main.removeCallbacks(clearExpiredWebViewSelection)
            main.postDelayed(clearExpiredWebViewSelection, expiresAt - now)
          }
        }
      }
    }
  }

  private fun loadIdentity(origin: GatewayOrigin): ClientIdentity? {
    val issuer = issuers[origin] ?: return null
    val alias = preferences.getString(origin.url, null) ?: return null
    return loadIdentity(alias, issuer)
  }

  private fun loadIdentity(alias: String, issuer: String): ClientIdentity? {
    return try {
      val key = KeyChain.getPrivateKey(context, alias) ?: return null
      val chain = KeyChain.getCertificateChain(context, alias) ?: return null
      ClientIdentity.fromChain(key, chain, issuer)
    } catch (_: InterruptedException) {
      Thread.currentThread().interrupt()
      null
    } catch (_: Exception) {
      null
    }
  }

  companion object {
    fun fromBuildPolicy(context: Context): GatewayClientCertificates? {
      val json = String(Base64.decode(BuildConfig.CLIENT_CERT_ISSUERS, Base64.NO_WRAP), Charsets.UTF_8)
      val configured = try {
        JSONObject(json)
      } catch (_: org.json.JSONException) {
        return null
      }
      val issuers = buildMap {
        for (site in configured.keys()) {
          val origin = GatewayOrigin.fromUrl(site)?.takeIf { it.url == site } ?: continue
          val fingerprint = (configured.opt(site) as? String)?.replace(":", "")?.lowercase() ?: continue
          if (fingerprint.matches(Regex("[0-9a-f]{64}"))) put(origin, fingerprint)
        }
      }
      return if (issuers.isEmpty()) null else GatewayClientCertificates(context, issuers)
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
