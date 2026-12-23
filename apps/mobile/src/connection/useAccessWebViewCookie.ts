import { useEffect, useState } from "react";
import { gatewayAuth } from "../lib/gateway";

type CookieState = "pending" | "direct" | "access" | "failed";

export function useAccessWebViewCookie(
  url: string | undefined,
  revision: number | string,
  timeoutMs?: number,
): CookieState {
  const [result, setResult] = useState<{
    url: string;
    revision: number | string;
    state: CookieState;
  }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- initializes the native cookie jar before the stream WebView mounts.
  useEffect(() => {
    if (!url) return;
    let active = true;
    const finish = (state: CookieState) => {
      if (!active) return;
      active = false;
      clearTimeout(timer);
      setResult({ url, revision, state });
    };
    const timer =
      timeoutMs === undefined ? undefined : setTimeout(() => finish("failed"), timeoutMs);
    void gatewayAuth.cookies(url).then(
      (protectedEnvironment) => finish(protectedEnvironment ? "access" : "direct"),
      () => finish("failed"),
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [url, revision, timeoutMs]);
  if (!url) return "direct";
  return result?.url === url && result.revision === revision ? result.state : "pending";
}
