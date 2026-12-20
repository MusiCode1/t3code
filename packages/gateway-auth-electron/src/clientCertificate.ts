// oxlint-disable-next-line effecttsgo/node-builtin-import -- Node X509Certificate checks the PEM chain supplied by Electron.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Load public trust anchors before Electron starts its network service.
import * as NodeFS from "node:fs";
import {
  clientCertificateIssuerPaths,
  selectClientCertificate,
} from "@t3tools/gateway-auth-client-cert/core";
import type { App, Certificate, Event, Session, WebContents } from "electron";

function isCurrent(certificate: NodeCrypto.X509Certificate, now: number): boolean {
  return certificate.validFromDate.getTime() <= now && now < certificate.validToDate.getTime();
}

function issuedBy(
  certificate: NodeCrypto.X509Certificate,
  issuer: NodeCrypto.X509Certificate,
): boolean {
  return certificate.checkIssued(issuer) && certificate.verify(issuer.publicKey);
}

function chainsTo(certificate: Certificate, ca: NodeCrypto.X509Certificate, now: number): boolean {
  try {
    let child = new NodeCrypto.X509Certificate(certificate.data);
    if (child.ca || !isCurrent(child, now) || !isCurrent(ca, now)) return false;
    let intermediate: Certificate | undefined = certificate.issuerCert;
    // Chromium omits the requested CA from issuerCert, including on directly signed leaves.
    while (!issuedBy(child, ca)) {
      if (!intermediate) return false;
      const issuer = new NodeCrypto.X509Certificate(intermediate.data);
      if (
        !issuer.ca ||
        !isCurrent(issuer, now) ||
        !issuedBy(child, issuer) ||
        issuer.fingerprint256 === child.fingerprint256
      )
        return false;
      child = issuer;
      intermediate = intermediate.issuerCert;
    }
    return true;
  } catch {
    return false;
  }
}

export function createClientCertificatePolicy(config: string | undefined) {
  const paths = clientCertificateIssuerPaths(config);
  const authorities = new Map<string, NodeCrypto.X509Certificate>();
  for (const [origin, path] of paths) {
    try {
      const ca = new NodeCrypto.X509Certificate(NodeFS.readFileSync(path));
      if (ca.ca) authorities.set(origin, ca);
    } catch {
      // Unusable policies never select a certificate. Access remains available.
    }
  }

  return {
    configure(commandLine: Pick<App["commandLine"], "appendSwitch">) {
      if (paths.size > 0) commandLine.appendSwitch("disable-quic");
    },
    listener(now: () => number, isMainRenderer: (contents: WebContents) => boolean) {
      return (
        event: Event,
        contents: WebContents | null,
        hostAndPort: string,
        certificates: Certificate[],
        callback: (certificate: Certificate) => void,
      ) => {
        event.preventDefault();
        const continueRequest = callback as (certificate?: Certificate) => void;
        if (contents !== null && !isMainRenderer(contents)) {
          continueRequest();
          return;
        }
        // Electron emits Chromium's host_and_port for both app and WebContents.
        const origin = URL.parse(`https://${hostAndPort}`)?.origin ?? "";
        const ca = authorities.get(origin);
        const timestamp = now();
        continueRequest(
          ca === undefined
            ? undefined
            : selectClientCertificate({
                certificates,
                nowSeconds: timestamp / 1000,
                matchesIssuer: (certificate) => chainsTo(certificate, ca, timestamp),
              }),
        );
      };
    },
    installWebSocketWarmup(
      session: Pick<Session, "fetch" | "webRequest">,
      contents: Pick<WebContents, "id">,
      desktopOrigin: string,
    ): () => void {
      if (authorities.size === 0) return () => {};
      const inFlight = new Map<string, Promise<void>>();
      const warmup = async (origin: string) => {
        const response = await session.fetch(`${origin}/.well-known/t3/environment`, {
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.timeout(5_000),
        });
        await response.body?.cancel();
      };
      session.webRequest.onBeforeRequest({ urls: ["wss://*/*"] }, (details, callback) => {
        const url = URL.parse(details.url);
        const origin = url?.protocol === "wss:" ? `https://${url.host}` : "";
        if (
          !authorities.has(origin) ||
          details.webContentsId !== contents.id ||
          (details.initiatorOrigin !== undefined && details.initiatorOrigin !== desktopOrigin) ||
          (details.frame != null && details.frame.parent !== null)
        ) {
          callback({});
          return;
        }

        // A fresh Chromium WebSocket cannot request a client certificate. Use the same
        // network session first, including on retry and after a cached choice is cleared.
        let pending = inFlight.get(origin);
        if (pending === undefined) {
          pending = warmup(origin)
            .catch(() => undefined)
            .finally(() => inFlight.delete(origin));
          inFlight.set(origin, pending);
        }
        void pending.then(() => callback({}));
      });
      return () => session.webRequest.onBeforeRequest(null);
    },
  };
}

let desktopPolicy = createClientCertificatePolicy(undefined);

export function configureDesktopClientCertificates(
  commandLine: App["commandLine"],
  config: string | undefined,
) {
  desktopPolicy = createClientCertificatePolicy(config);
  desktopPolicy.configure(commandLine);
}

export function desktopClientCertificatePolicy() {
  return desktopPolicy;
}
