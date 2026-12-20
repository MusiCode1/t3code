# Android gateway authentication

Install the client certificate in Android credential storage. In the environment form or the saved environment, use the client-certificate action to select it in Android KeyChain. The app associates the selection with the exact HTTPS origin, including its port. It stores the alias and the SHA-256 fingerprint of the issuer certificate and uses the private key through KeyChain.

Cloudflare Access remains available from the environment. **Give each gateway a dedicated hostname.** Android's existing Access cookie is scoped to the hostname and may be sent to different HTTPS ports on that host. WebView and native transports that consume that cookie share this behavior. The Access authorization header and the client certificate are scoped to the exact origin. See [RFC 6265, section 8.5](https://www.rfc-editor.org/rfc/rfc6265#section-8.5).

Android records the SHA-256 fingerprint of the issuer when KeyChain supplies it. If KeyChain
returns only the selected leaf, Android pins that exact certificate. Choose the certificate
again after replacing a pinned leaf.

For the certificate and Access sign-in paths, configure the Access application
to [answer CORS preflight requests](../gateway-auth-electron/README.md#cloudflare-access).
