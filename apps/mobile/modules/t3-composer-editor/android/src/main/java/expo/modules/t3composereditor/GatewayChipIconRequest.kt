package expo.modules.t3composereditor

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import com.facebook.react.modules.network.OkHttpClientProvider
import okhttp3.CookieJar
import okhttp3.Request

internal object GatewayChipIconRequest {
  // fork(gateway-auth): share the app's origin-bound transport for provider icons.
  private val httpClient by lazy {
    OkHttpClientProvider.createClient().newBuilder()
      .cookieJar(CookieJar.NO_COOKIES)
      .cache(null)
      .build()
  }

  fun load(uri: String): Bitmap? {
    val request = Request.Builder().url(uri).build()
    return httpClient.newCall(request).execute().use { response ->
      if (response.isSuccessful) response.body?.byteStream()?.let(BitmapFactory::decodeStream)
      else null
    }
  }
}
