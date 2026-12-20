package expo.modules.t3accesshandoff

import android.app.Activity
import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.security.KeyChain
import android.util.Log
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
  private class Binding(val alias: String, val pin: String)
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
  private class Choice(val origin: GatewayOrigin, val complete: (Boolean) -> Unit) {
    var saved = false
  }
  @Volatile private var choice: Choice? = null
  private var webViewHasDecision = false
  private var webViewExpiresAt = Long.MAX_VALUE
  private var webViewClearId = 0L
  private val clearExpiredWebViewSelection = Runnable { clearWebViewSelection("expiry") }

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
    return hasBinding(origin)
  }

  fun hasBinding(origin: GatewayOrigin): Boolean = bindings.containsKey(origin)

  fun choose(activity: Activity, url: String, replace: Boolean, complete: (Boolean) -> Unit) {
    val origin = GatewayOrigin.fromUrl(url)
    if (origin == null) {
      complete(false)
      return
    }

    executor.execute {
      if (choice != null) {
        main.post { complete(false) }
        return@execute
      }
      val pending = Choice(origin, complete)
      choice = pending
      if (!replace && loadIdentity(origin) != null) {
        finishChoice(pending, true)
      } else {
        main.post { showPicker(activity, pending) }
      }
    }
  }

  private fun showPicker(activity: Activity, pending: Choice) {
    if (choice !== pending) return
    if (activity.isFinishing || activity.isDestroyed) {
      executor.execute { finishChoice(pending, false) }
      return
    }

    val origin = pending.origin
    try {
      KeyChain.choosePrivateKeyAlias(
        activity,
        { alias -> executor.execute { saveChoice(pending, alias) } },
        arrayOf("RSA", "EC"),
        null,
        Uri.parse(origin.url),
        bindings[origin]?.alias,
      )
    } catch (_: RuntimeException) {
      executor.execute { finishChoice(pending, false) }
    }
  }

  // The executor serializes choice, persistence and native connection cleanup.
  private fun saveChoice(pending: Choice, alias: String?) {
    if (choice !== pending) return
    val selected = alias?.let(::loadIdentity)
    if (alias == null || selected == null || !selected.isValid()) {
      finishChoice(pending, false)
      return
    }

    val binding = Binding(alias, selected.enrollmentPin)
    val origin = pending.origin
    val encoded = JSONArray().put(binding.alias).put(binding.pin).toString()
    if (!preferences.edit().putString(origin.url, encoded).commit()) {
      finishChoice(pending, false)
      return
    }
    pending.saved = true
    synchronized(bindings) { bindings[origin] = binding }
    refreshConnections(origin) { cleared ->
      executor.execute { finishChoice(pending, cleared) }
    }
  }

  private fun finishChoice(pending: Choice, success: Boolean) {
    if (choice !== pending) return
    choice = null
    main.post { pending.complete(success) }
  }

  fun forget(url: String, complete: (Boolean) -> Unit) {
    val origin = GatewayOrigin.fromUrl(url)
    if (origin == null) {
      complete(true)
      return
    }
    executor.execute {
      choice?.takeIf { it.origin == origin && !it.saved }?.let { finishChoice(it, false) }
      if (!bindings.containsKey(origin)) {
        main.post { complete(true) }
      } else if (preferences.edit().remove(origin.url).commit()) {
        synchronized(bindings) { bindings.remove(origin) }
        refreshConnections(origin, complete)
      } else {
        main.post { complete(false) }
      }
    }
  }

  private fun refreshConnections(origin: GatewayOrigin, complete: (Boolean) -> Unit) {
    // Cancel and evict on the executor: Conscrypt can write close_notify synchronously.
    val active = synchronized(dispatchers) { dispatchers.flatMap { it.runningCalls() } }
    active.filter { GatewayOrigin.fromUrl(it.request().url.toString()) == origin }.forEach { it.cancel() }
    val trackedPools = synchronized(pools) { pools.toList() }
    trackedPools.forEach(ConnectionPool::evictAll)
    main.post { clearWebViewSelection("binding-change", force = true, complete = complete) }
  }

  fun clearWebViewSelection(reason: String) {
    clearWebViewSelection(reason, force = false) {}
  }

  private fun clearWebViewSelection(reason: String, force: Boolean, complete: (Boolean) -> Unit) {
    if (!force && !webViewHasDecision) {
      complete(true)
      return
    }

    // WebView only exposes a process-wide clear, including the network TLS auth cache.
    webViewHasDecision = false
    webViewExpiresAt = Long.MAX_VALUE
    main.removeCallbacks(clearExpiredWebViewSelection)
    val clearId = ++webViewClearId
    Log.i("T3GatewayWebView", "clear-start reset=$clearId reason=$reason at=${SystemClock.uptimeMillis()}")
    try {
      WebView.clearClientCertPreferences {
        Log.i("T3GatewayWebView", "clear-end reset=$clearId result=ok at=${SystemClock.uptimeMillis()}")
        complete(true)
      }
    } catch (_: RuntimeException) {
      webViewHasDecision = true
      Log.i("T3GatewayWebView", "clear-end reset=$clearId result=error at=${SystemClock.uptimeMillis()}")
      complete(false)
    }
  }

  fun onWebViewRequest(request: ClientCertRequest, trace: String, isLive: () -> Boolean) {
    if (!isLive()) {
      ignore(request, trace, "view-destroyed")
      return
    }
    val origin = GatewayOrigin.fromPeer(request.host, request.port)
    if (origin == null) {
      ignore(request, trace, "invalid-origin")
      return
    }

    synchronized(bindings) {
      val binding = bindings[origin]
      if (binding == null) ignore(request, trace, "no-binding")
      else resolveWebViewRequest(request, origin, binding, trace, isLive)
    }
  }

  private fun resolveWebViewRequest(
    request: ClientCertRequest,
    origin: GatewayOrigin,
    binding: Binding,
    trace: String,
    isLive: () -> Boolean,
  ) {
    executor.execute {
      val identity = loadIdentity(binding)
      main.post {
        synchronized(bindings) {
          val current = bindings[origin]
          when {
            !isLive() -> ignore(request, trace, "view-destroyed")
            current == null -> ignore(request, trace, "binding-changed")
            // Re-evaluate the same challenge with the new binding so it cannot cache a
            // negative decision solely because KeyChain was reading the previous alias.
            current !== binding -> resolveWebViewRequest(request, origin, current, trace, isLive)
            identity == null -> ignore(request, trace, "identity-unavailable")
            else -> {
              val reason = identity.rejectionReason(request.keyTypes, request.principals)
              if (reason == null) proceed(request, identity, trace) else ignore(request, trace, reason)
            }
          }
        }
      }
    }
  }

  private fun ignore(request: ClientCertRequest, trace: String, reason: String) {
    webViewHasDecision = true
    Log.i("T3GatewayCert", "ignore $trace reason=$reason at=${SystemClock.uptimeMillis()}")
    request.ignore()
  }

  private fun proceed(request: ClientCertRequest, identity: ClientIdentity, trace: String) {
    webViewHasDecision = true
    request.proceed(identity.key, identity.chain)
    Log.i("T3GatewayCert", "proceed $trace at=${SystemClock.uptimeMillis()}")
    if (identity.expiresAt < webViewExpiresAt) {
      webViewExpiresAt = identity.expiresAt
      main.removeCallbacks(clearExpiredWebViewSelection)
      val remaining = (identity.expiresAt - System.currentTimeMillis()).coerceAtLeast(0)
      main.postDelayed(clearExpiredWebViewSelection, remaining)
    }
  }

  private fun loadIdentity(origin: GatewayOrigin): ClientIdentity? {
    val binding = bindings[origin] ?: return null
    return loadIdentity(binding)?.takeIf { it.isValid() && bindings[origin] === binding }
  }

  private fun loadIdentity(binding: Binding): ClientIdentity? =
    loadIdentity(binding.alias)?.takeIf { it.matchesPin(binding.pin) }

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
      val pin = fields.opt(1) as? String ?: return null
      if (alias.isBlank() || !pin.matches(Regex("(leaf:)?[0-9a-f]{64}"))) return null
      Binding(alias, pin)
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
