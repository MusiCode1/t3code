package expo.modules.t3accesshandoff

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.View
import android.webkit.ClientCertRequest
import android.webkit.WebView
import com.reactnativecommunity.webview.RNCWebView
import com.reactnativecommunity.webview.RNCWebViewClient

internal class GatewayWebViewAdapter(
  private val certificates: GatewayClientCertificates,
) : RNCWebViewClient.GatewayHooks {
  private class ViewState(val id: Int) {
    var clientInstalledAt: Long? = null
    var destroyed = false
    var navigation = 0
    var challenge = 0
    var port: Int? = null
    var attachListener: View.OnAttachStateChangeListener? = null
    var postedLoad: Runnable? = null
  }

  private val main = Handler(Looper.getMainLooper())
  private var lastViewId = 0

  override fun clientInstalled(view: RNCWebView) {
    val state = state(view)
    state.clientInstalledAt = SystemClock.uptimeMillis()
    if (state.port != null) trace(view, state, "client-installed")
  }

  override fun navigate(view: RNCWebView, url: String?, load: Runnable) {
    val state = state(view)
    val origin = url?.let(GatewayOrigin::fromUrl)
    val waitsForMount = origin != null && certificates.hasBinding(origin)

    cancelNavigation(view)
    state.port = origin?.port
    val navigation = state.navigation
    if (origin != null) trace(view, state, "source-queued", "bound=$waitsForMount")

    fun advance(mountTurnFinished: Boolean) {
      when (decideGatewayWebViewNavigation(
        destroyed = state.destroyed,
        current = navigation == state.navigation,
        waitsForMount = waitsForMount,
        attached = view.isAttachedToWindow,
        mountTurnFinished = mountTurnFinished,
      )) {
        GatewayWebViewNavigation.DROP -> Unit
        GatewayWebViewNavigation.WAIT_FOR_ATTACH -> {
          val listener = object : View.OnAttachStateChangeListener {
            override fun onViewAttachedToWindow(attached: View) {
              attached.removeOnAttachStateChangeListener(this)
              state.attachListener = null
              advance(false)
            }

            override fun onViewDetachedFromWindow(detached: View) = Unit
          }
          state.attachListener = listener
          view.addOnAttachStateChangeListener(listener)
        }
        GatewayWebViewNavigation.WAIT_FOR_MOUNT -> {
          // Fabric can set source props and drop or replace views in the same UI turn.
          val task = Runnable {
            state.postedLoad = null
            advance(true)
          }
          state.postedLoad = task
          main.post(task)
        }
        GatewayWebViewNavigation.LOAD -> {
          if (origin != null) trace(view, state, "source-load")
          load.run()
        }
      }
    }

    advance(false)
  }

  override fun cancelNavigation(view: RNCWebView) {
    val state = state(view)
    if (state.attachListener != null || state.postedLoad != null) {
      trace(view, state, "source-cancel")
    }
    state.navigation++
    state.attachListener?.let(view::removeOnAttachStateChangeListener)
    state.attachListener = null
    state.postedLoad?.let(main::removeCallbacks)
    state.postedLoad = null
  }

  override fun beforeDestroy(view: RNCWebView): Boolean {
    val state = state(view)
    if (state.destroyed) return false
    state.destroyed = true
    if (state.port != null) trace(view, state, "destroy")
    cancelNavigation(view)
    // Stop while the RNC client is still installed. Chromium replaces it during destroy().
    view.stopLoading()
    return true
  }

  override fun pageStarted(view: WebView, url: String?) {
    val origin = url?.let(GatewayOrigin::fromUrl) ?: return
    trace(view, state(view), "page-start", "pagePort=${origin.port}")
  }

  override fun clientCertificateRequested(view: WebView, request: ClientCertRequest) {
    val state = state(view)
    val peer = "request=${++state.challenge} peerPort=${request.port}"
    val description = "view=${state.id} nav=${state.navigation} $peer"
    trace(view, state, "challenge", peer)
    certificates.onWebViewRequest(request, description) { !state.destroyed }
  }

  private fun state(view: WebView): ViewState {
    val existing = view.getTag(R.id.t3_gateway_webview_state) as? ViewState
    if (existing != null) return existing
    return ViewState(++lastViewId).also { view.setTag(R.id.t3_gateway_webview_state, it) }
  }

  private fun trace(view: WebView, state: ViewState, event: String, detail: String = "") {
    Log.i(
      "T3GatewayWebView",
      "$event view=${state.id} nav=${state.navigation} port=${state.port} attached=${view.isAttachedToWindow}" +
        " destroyed=${state.destroyed} clientAt=${state.clientInstalledAt} at=${SystemClock.uptimeMillis()} $detail",
    )
  }
}
