package expo.modules.t3mediabuttons

import android.content.Context
import android.content.pm.PackageManager
import android.media.session.MediaSessionManager
import android.os.Handler
import android.os.HandlerThread
import android.view.KeyEvent
import java.lang.reflect.Proxy

// System API absent from public SDK stubs. Never change hidden API policy if lookup fails.
internal class MediaKeyListener(
  private val revoked: () -> Unit,
  private val dispatch: (KeyEvent) -> Boolean,
) {
  private val api by lazy {
    runCatching {
      val type = Class.forName("android.media.session.MediaSessionManager\$OnMediaKeyListener")
      MediaSessionManager::class.java.getMethod("setOnMediaKeyListener", type, Handler::class.java)
    }.getOrNull()
  }

  private var manager: MediaSessionManager? = null
  private var thread: HandlerThread? = null
  @Volatile private var current: Any? = null
  private var failed = false
  val active get() = current != null

  fun available(context: Context) = !failed && granted(context) && api != null

  private fun granted(context: Context) =
    context.checkSelfPermission("android.permission.SET_MEDIA_KEY_LISTENER") == PackageManager.PERMISSION_GRANTED

  fun start(context: Context): Boolean {
    if (!granted(context)) {
      stop()
      return false
    }
    if (current != null) return true
    val method = api ?: return false
    val type = method.parameterTypes.first()
    return runCatching {
      val callback = Proxy.newProxyInstance(context.classLoader, arrayOf(type)) { proxy, call, args ->
        when (call.name) {
          "onMediaKey" -> when {
            current !== proxy -> false
            !granted(context) -> {
              // Revocation also removes permission to unregister. Disable the proxy immediately.
              current = null
              revoked()
              false
            }
            else -> dispatch(args!![0] as KeyEvent)
          }
          "equals" -> proxy === args?.firstOrNull()
          "hashCode" -> System.identityHashCode(proxy)
          "toString" -> "T3MediaKeyListener"
          else -> null
        }
      }
      val worker = thread ?: HandlerThread("T3MediaKeys").also { it.start(); thread = it }
      current = callback
      manager = context.applicationContext.getSystemService(MediaSessionManager::class.java)
      method.invoke(manager, callback, Handler(worker.looper))
      failed = false
      true
    }.getOrElse {
      current = null
      failed = true
      false
    }
  }

  fun stop() {
    if (manager == null) return
    current = null
    runCatching {
      api?.invoke(manager, null, null)
      manager = null
    }
  }

  fun destroy() {
    stop()
    thread?.quitSafely()
    thread = null
  }
}
