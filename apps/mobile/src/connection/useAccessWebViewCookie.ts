import { useEffect, useState } from "react";
import { hasAccessSession, syncAccessCookie } from "./cloudflareAccess";

type CookieState = "pending" | "direct" | "access" | "failed";

export function useAccessWebViewCookie(url: string | undefined, revision: number): CookieState {
  const [result, setResult] = useState<{ url: string; revision: number; state: CookieState }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- initializes the native cookie jar before the stream WebView mounts.
  useEffect(() => {
    if (!url) return;
    let active = true;
    void (async () => {
      try {
        const protectedEnvironment = await hasAccessSession(url);
        if (protectedEnvironment) await syncAccessCookie(url);
        if (active) setResult({ url, revision, state: protectedEnvironment ? "access" : "direct" });
      } catch {
        if (active) setResult({ url, revision, state: "failed" });
      }
    })();
    return () => {
      active = false;
    };
  }, [url, revision]);
  if (!url) return "direct";
  return result?.url === url && result.revision === revision ? result.state : "pending";
}
