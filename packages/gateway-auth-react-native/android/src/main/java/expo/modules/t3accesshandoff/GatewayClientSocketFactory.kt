package expo.modules.t3accesshandoff

import java.net.InetAddress
import java.net.Socket
import java.security.MessageDigest
import java.security.Principal
import java.security.PrivateKey
import java.security.cert.X509Certificate
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.X509KeyManager
import javax.net.ssl.X509TrustManager

internal class GatewayClientSocketFactory(
  private val platform: SSLSocketFactory,
  private val trustManager: X509TrustManager,
  private val loadIdentity: (GatewayOrigin) -> ClientIdentity?,
) : SSLSocketFactory() {
  // OkHttp layers TLS over a connected socket, giving us the actual HTTPS host and port even
  // through a proxy. The credential belongs only to that socket and has no shared TLS session cache.
  override fun createSocket(socket: Socket, host: String, port: Int, autoClose: Boolean): Socket {
    val identity = GatewayOrigin.fromPeer(host, port)?.let(loadIdentity)
      ?: return platform.createSocket(socket, host, port, autoClose)
    val factory = SSLContext.getInstance("TLS").apply {
      init(arrayOf(ClientKeyManager(identity)), arrayOf(trustManager), null)
    }.socketFactory
    return (factory.createSocket(socket, host, port, autoClose) as SSLSocket).apply {
      // Verify the peer name during the handshake, before releasing the credential.
      sslParameters = sslParameters.apply { endpointIdentificationAlgorithm = "HTTPS" }
    }
  }

  override fun getDefaultCipherSuites(): Array<String> = platform.defaultCipherSuites
  override fun getSupportedCipherSuites(): Array<String> = platform.supportedCipherSuites
  override fun createSocket(): Socket = platform.createSocket()
  override fun createSocket(host: String, port: Int): Socket = platform.createSocket(host, port)
  override fun createSocket(host: InetAddress, port: Int): Socket = platform.createSocket(host, port)
  override fun createSocket(host: String, port: Int, local: InetAddress, localPort: Int): Socket =
    platform.createSocket(host, port, local, localPort)
  override fun createSocket(host: InetAddress, port: Int, local: InetAddress, localPort: Int): Socket =
    platform.createSocket(host, port, local, localPort)
}

private class ClientKeyManager(private val identity: ClientIdentity) : X509KeyManager {
  override fun chooseClientAlias(types: Array<out String>?, issuers: Array<out Principal>?, socket: Socket?): String? =
    "gateway".takeIf { identity.matches(types, issuers) }

  override fun getClientAliases(type: String?, issuers: Array<out Principal>?): Array<String>? =
    if (type != null && identity.matches(arrayOf(type), issuers)) arrayOf("gateway") else null

  override fun getCertificateChain(alias: String?): Array<X509Certificate>? =
    identity.chain.takeIf { alias == "gateway" }

  override fun getPrivateKey(alias: String?): PrivateKey? = identity.key.takeIf { alias == "gateway" }
  override fun getServerAliases(type: String?, issuers: Array<out Principal>?): Array<String>? = null
  override fun chooseServerAlias(type: String?, issuers: Array<out Principal>?, socket: Socket?): String? = null
}

internal class ClientIdentity private constructor(
  val key: PrivateKey,
  val chain: Array<X509Certificate>,
  private val issuerFingerprint: String?,
) {
  val expiresAt: Long = chain.minOf { it.notAfter.time }
  private val validFrom: Long = chain.maxOf { it.notBefore.time }
  private val leafPin = "leaf:" + fingerprint(chain.first())
  val enrollmentPin: String get() = issuerFingerprint ?: leafPin

  fun matchesPin(pin: String): Boolean = pin == issuerFingerprint || pin == leafPin

  fun isValid(): Boolean = System.currentTimeMillis() in validFrom until expiresAt

  fun matches(keyTypes: Array<out String>?, issuers: Array<out Principal>?): Boolean =
    rejectionReason(keyTypes, issuers) == null

  fun rejectionReason(keyTypes: Array<out String>?, issuers: Array<out Principal>?): String? =
    when {
      !isValid() -> "validity"
      keyTypes != null && keyTypes.none { it == key.algorithm } -> "key-type"
      !issuers.isNullOrEmpty() && chain.none { it.issuerX500Principal in issuers } -> "issuer"
      else -> null
    }

  companion object {
    fun fromChain(key: PrivateKey, chain: Array<X509Certificate>): ClientIdentity? {
      val leaf = chain.firstOrNull() ?: return null
      val issuer = chain.getOrNull(1)
      if (leaf.basicConstraints >= 0 ||
        leaf.publicKey.algorithm != key.algorithm || leaf.keyUsage?.getOrNull(0) == false ||
        leaf.extendedKeyUsage?.none { it == "1.3.6.1.5.5.7.3.2" || it == "2.5.29.37.0" } == true
      ) return null
      if (issuer != null) {
        if (issuer.basicConstraints < 0 || leaf.issuerX500Principal != issuer.subjectX500Principal) return null
        leaf.verify(issuer.publicKey)
      }
      // KeyChain may return only the selected leaf. Bind that exact certificate when the issuer is unavailable.
      return ClientIdentity(key, chain, issuer?.let(::fingerprint))
    }

    private fun fingerprint(certificate: X509Certificate): String =
      MessageDigest.getInstance("SHA-256").digest(certificate.encoded).joinToString("") { "%02x".format(it) }
  }
}
