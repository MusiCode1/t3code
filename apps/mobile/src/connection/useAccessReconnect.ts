import { useEffect, useState } from "react";
import { accessSessionExpiry, probeAccess } from "./cloudflareAccess";

export function useAccessReconnect(url: string | null, connectionFailed: boolean): boolean {
  const [requiredFor, setRequiredFor] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- watches the Access grant's expiry and probes the edge after connection failure.
  useEffect(() => {
    if (!url) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      const expiresAt = await accessSessionExpiry(url);
      if (!active) return;
      if (expiresAt === null) {
        setRequiredFor(null);
        return;
      }
      const expired = expiresAt <= Date.now();
      if (!expired) {
        timer = setTimeout(
          () => {
            if (active) setRequiredFor(url);
          },
          Math.min(expiresAt - Date.now(), 2_147_483_647),
        );
      }
      const required = expired || (connectionFailed && (await probeAccess(url)));
      if (active) setRequiredFor(required || expiresAt <= Date.now() ? url : null);
    })().catch(() => undefined);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [url, connectionFailed]);
  return url !== null && requiredFor === url;
}
