# Desktop gateway authentication

For a gateway that uses mutual TLS, install the client certificate and its private key in the
operating system certificate store that Electron uses. Set `T3CODE_GATEWAY_CLIENT_CERT_ISSUERS`
when launching Desktop. It is a JSON object mapping exact HTTPS origins to local PEM files
containing the corresponding client CA certificates. Use the CA certificate that you trust to
issue client certificates for that gateway.

```sh
T3CODE_GATEWAY_CLIENT_CERT_ISSUERS='{"https://gateway.example.test":"/path/to/client-ca.pem"}' ./T3Code.AppImage
```

Replace a fingerprint-only value from an older test build with the path to the CA PEM.
A non-default HTTPS port must appear in the origin. Desktop disables QUIC when this policy is
configured and makes an HTTPS request in the main window's session before opening a configured
gateway WebSocket, so Chromium can select the certificate before the upgrade.

## Cloudflare Access

For both client-certificate and interactive Access sign-in, configure the Access application
to [respond to CORS preflight requests](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/cors/#configure-response-to-preflight-requests).
Set the origins, methods and headers the client needs, including `authorization` and any enabled
tracing headers such as `b3` and `traceparent`. Access must answer `OPTIONS` before requiring an
authenticated request.
