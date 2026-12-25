# Gateway authentication for web and desktop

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

## Cloudflare Access in the browser

The web client signs in to a T3 server on another HTTPS origin in a popup. Both origins must share
a site, such as `https://one.example.com` and `https://two.example.com`: browsers may withhold the
Access cookie between sites. This does not work from `app.t3.codes`.

1. On each server that others connect to, set the web origins it accepts and restart it. The list
   is exact HTTPS origins separated by commas. These pages can act as the signed-in Access user, so
   list only T3 servers you run.

   ```sh
   T3CODE_GATEWAY_WEB_ORIGINS=https://one.example.com,https://two.example.com
   ```

2. In that server's Access application, answer CORS preflight requests for the same origins and
   for `t3code://app` if you use Desktop. Allow credentials. A wildcard origin does not work with
   credentials.

Access keeps its token in an HttpOnly cookie. The page receives only a one-use T3 pairing
credential, encrypted to a key it made for that sign-in. Disk image previews do not carry the
cookie yet, so open those on the server's own address.
