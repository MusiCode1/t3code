import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { sameAssistantTarget } from "../assistant/assistantTarget";

export function overlayReturnAccess(
  ref: ScopedThreadRef,
  snapshot: {
    readonly catalogReady: boolean;
    readonly registered: boolean;
    readonly connected: boolean;
    readonly authorized: boolean;
    readonly denied: boolean;
    readonly synchronized: boolean;
    readonly thread: ScopedThreadRef | null;
  },
): "ready" | "waiting" | "denied" {
  if (!snapshot.catalogReady) return "waiting";
  if (!snapshot.registered || snapshot.denied) return "denied";
  if (!snapshot.connected || !snapshot.authorized || !snapshot.synchronized) return "waiting";
  return sameAssistantTarget(snapshot.thread, ref) ? "ready" : "denied";
}
