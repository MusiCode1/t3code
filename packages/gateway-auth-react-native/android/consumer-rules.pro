# GatewayOkHttp composes the active RN factory and updates its cached client.
-keepclassmembers class com.facebook.react.modules.network.OkHttpClientProvider {
    static com.facebook.react.modules.network.OkHttpClientFactory factory;
    static okhttp3.OkHttpClient client;
}
