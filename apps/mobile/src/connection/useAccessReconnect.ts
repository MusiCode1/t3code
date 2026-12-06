import type { ConnectionCatalogEntry } from "@t3tools/client-runtime/connection";
import { useEffect, useState } from "react";
import { findEnvironmentGateway } from "./gateway/environment";
import { gatewayAuth } from "./gateway/registry";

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
      update(canReconnect && expiresAt <= Date.now());
      if (!canReconnect || expiresAt <= Date.now()) return;

      const watchExpiry = () => {
        const remaining = expiresAt - Date.now();
        if (remaining <= 0) update(true);
        else timer = setTimeout(watchExpiry, Math.min(remaining, 2_147_483_647));
      };
      watchExpiry();
      if (connectionFailed && (await gatewayAuth.probe(url)) !== null) update(true);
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
