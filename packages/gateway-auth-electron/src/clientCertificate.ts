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

function createCertificateSelection(config: string | undefined, now: () => number) {
  const issuers = clientCertificateIssuers(config);
  return (
    event: Event,
    url: string,
    certificates: Certificate[],
    callback: (certificate: Certificate) => void,
  ) => {
    event.preventDefault();
    const origin = URL.parse(url)?.origin ?? "";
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
    const continueRequest: (certificate?: Certificate) => void = callback as (
      certificate?: Certificate,
    ) => void;
    if (selected === undefined) continueRequest();
    else continueRequest(selected.cert);
  };
}

export function installClientCertificateSelection(
  contents: Pick<WebContents, "on">,
  config: string | undefined,
  now: () => number,
) {
  contents.on("select-client-certificate", createCertificateSelection(config, now));
}

export function createMainProcessClientCertificateListener(
  config: string | undefined,
  now: () => number,
) {
  const select = createCertificateSelection(config, now);
  return (
    event: Event,
    contents: WebContents | null,
    url: string,
    certificates: Certificate[],
    callback: (certificate: Certificate) => void,
  ) => {
    if (contents === null) select(event, url, certificates, callback);
  };
}
