import { useEffect, useState } from "react";
import { gatewayAuth } from "./gateway/registry";

export function useAccessReconnect(url: string | null, connectionFailed: boolean) {
  const [status, setStatus] = useState<{ url: string; required: boolean } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- watches the gateway grant's expiry and probes the edge after connection failure.
  useEffect(() => {
    if (!url) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      const session = await gatewayAuth.session(url);
      if (!active) return;
      if (!session) {
        setStatus(null);
        return;
      }
      const { expiresAt } = session;
      const expired = expiresAt <= Date.now();
      if (!expired) {
        timer = setTimeout(
          () => {
            if (active) setStatus({ url, required: true });
          },
          Math.min(expiresAt - Date.now(), 2_147_483_647),
        );
      }
      const blocked = connectionFailed && (await gatewayAuth.probe(url)) !== null;
      if (active) setStatus({ url, required: blocked || expiresAt <= Date.now() });
    })().catch(() => undefined);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [url, connectionFailed]);
  return status?.url === url ? status : null;
}
