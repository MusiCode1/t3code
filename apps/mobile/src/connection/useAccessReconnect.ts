import type { ConnectionCatalogEntry } from "@t3tools/client-runtime/connection";
import { useEffect, useState } from "react";
import { findEnvironmentGateway } from "./gateway/environment";
import { hasClientCertificateBinding, probeGatewayTransport } from "../lib/gateway";

export function useAccessReconnect(
  entry: ConnectionCatalogEntry | null,
  connected: boolean,
  connectedUrl: string | null,
  connectionFailed: boolean,
) {
  const [status, setStatus] = useState<{
    entry: ConnectionCatalogEntry | null;
    connected: boolean;
    connectedUrl: string | null;
    url: string;
    required: boolean;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- watches the gateway grant's expiry and probes the edge after connection failure.
  useEffect(() => {
    if (!entry) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      const route = await findEnvironmentGateway({ entry, connected, connectedUrl });
      if (!active) return;
      if (!route) {
        setStatus(null);
        return;
      }

      const { url, canReconnect, expiresAt } = route;
      const update = (required: boolean) => {
        if (active) setStatus({ entry, connected, connectedUrl, url, required });
      };
      if (!canReconnect) {
        update(false);
        return;
      }

      const watchExpiry = () => {
        const remaining = expiresAt - Date.now();
        if (remaining > 0) {
          timer = setTimeout(watchExpiry, Math.min(remaining, 2_147_483_647));
        } else if (hasClientCertificateBinding(url)) {
          void probeGatewayTransport(url)
            .then((provider) => update(provider !== null))
            .catch(() => update(true));
        } else {
          update(true);
        }
      };
      update(false);
      watchExpiry();
      if (connectionFailed && expiresAt > Date.now() && (await probeGatewayTransport(url)) !== null)
        update(true);
    })().catch(() => undefined);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [entry, connected, connectedUrl, connectionFailed]);
  if (status?.entry !== entry) return null;
  return {
    url: status.url,
    required:
      status.connected === connected && status.connectedUrl === connectedUrl && status.required,
  };
}
