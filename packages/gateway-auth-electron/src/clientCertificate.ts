// oxlint-disable-next-line effecttsgo/node-builtin-import -- Node X509Certificate parses the certificate object supplied by Electron.
import * as NodeCrypto from "node:crypto";
import {
  clientCertificateIssuers,
  selectClientCertificate,
} from "@t3tools/gateway-auth-client-cert/core";
import type { Certificate, Event, WebContents } from "electron";

function readIssuerFingerprint(certificate: Certificate): string | undefined {
  if (!certificate.issuerCert?.data) return undefined;
  try {
    return new NodeCrypto.X509Certificate(certificate.issuerCert.data).fingerprint256;
  } catch {
    return undefined;
  }
}

export function createClientCertificateListener(
  config: string | undefined,
  now: () => number,
  isMainRenderer: (contents: WebContents) => boolean,
) {
  const issuers = clientCertificateIssuers(config);
  return (
    event: Event,
    contents: WebContents | null,
    hostAndPort: string,
    certificates: Certificate[],
    callback: (certificate: Certificate) => void,
  ) => {
    event.preventDefault();
    const continueRequest: (certificate?: Certificate) => void = callback as (
      certificate?: Certificate,
    ) => void;
    if (contents !== null && !isMainRenderer(contents)) {
      continueRequest();
      return;
    }

    // Electron emits Chromium's host_and_port for both app and WebContents.
    const origin = URL.parse(`https://${hostAndPort}`)?.origin ?? "";
    const candidates = issuers.has(origin)
      ? certificates.map((cert) => {
          const issuer = readIssuerFingerprint(cert);
          return {
            cert,
            fingerprint: cert.fingerprint,
            validStart: cert.validStart,
            validExpiry: cert.validExpiry,
            ...(issuer === undefined ? {} : { issuerCert: { fingerprint: issuer } }),
          };
        })
      : [];
    const selected = selectClientCertificate({
      origin,
      issuers,
      certificates: candidates,
      nowSeconds: now() / 1000,
    });
    if (selected === undefined) continueRequest();
    else continueRequest(selected.cert);
  };
}
