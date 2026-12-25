import { secureOrigin, webHandoffChannel } from "@t3tools/gateway-auth-core/core";

import type { GatewayOrigins } from "./gatewayOrigins.ts";
import { createWebHandoff } from "./handoff.ts";

const ATTEMPT_LIFETIME_MS = 5 * 60 * 1_000;

type Attempt = {
  readonly id: string;
  readonly origin: string;
  readonly handoff: Awaited<ReturnType<typeof createWebHandoff>>;
  readonly controller: AbortController;
  readonly signal: AbortSignal;
  phase: "prepared" | "browser" | "pairing";
};

function receiveCredential({ handoff, signal }: Attempt) {
  return new Promise<string | null>((resolve, reject) => {
    const channel = new BroadcastChannel(webHandoffChannel);
    const settle = (finish: () => void) => {
      channel.close();
      signal.removeEventListener("abort", cancel);
      finish();
    };
    const cancel = () => settle(() => resolve(null));
    channel.addEventListener("message", (event) => {
      void handoff.read(event.data).then(
        (credential) => {
          if (credential !== undefined) settle(() => resolve(credential));
        },
        (error: unknown) => settle(() => reject(error)),
      );
    });
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, { once: true });
  });
}

/** The browser counterpart of the desktop `gatewayAccess` bridge. */
export function createWebAccess(origins: GatewayOrigins) {
  let attempt: Attempt | undefined;

  function end(current: Attempt) {
    if (attempt !== current) return;
    attempt = undefined;
    origins.setPending(null);
    current.controller.abort();
  }

  return {
    // The page cannot read the gateway cookie or its expiry. A saved origin that does not connect
    // offers sign-in again.
    async status(url: string): Promise<"missing" | "active"> {
      const origin = secureOrigin(url);
      return origin !== null && origins.has(origin) ? "active" : "missing";
    },
    async forget(url: string) {
      const origin = secureOrigin(url);
      if (origin === null) return false;
      if (attempt?.origin === origin) end(attempt);
      if (origins.has(origin)) origins.remove(origin);
      return true;
    },
    async begin(url: string) {
      const origin = secureOrigin(url);
      const webOrigin = secureOrigin(location.origin);
      if (origin === null || webOrigin === null || origin === webOrigin) return null;
      const handoff = await createWebHandoff(origin, webOrigin);
      if (attempt !== undefined && !attempt.signal.aborted) return null;
      const controller = new AbortController();
      attempt = {
        id: crypto.randomUUID(),
        origin,
        handoff,
        controller,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(ATTEMPT_LIFETIME_MS)]),
        phase: "prepared",
      };
      return { id: attempt.id, code: handoff.code };
    },
    async open(id: string) {
      const current = attempt;
      if (current?.id !== id || current.phase !== "prepared" || current.signal.aborted) return null;
      current.phase = "browser";
      const credential = receiveCredential(current);
      // The identity provider may cut the window off from this page, so its `closed` flag cannot
      // tell a cancelled sign-in from one in progress.
      if (window.open(current.handoff.url, "_blank", "popup,width=520,height=720") === null) {
        end(current);
        throw new Error("The browser blocked the sign-in window");
      }
      const pairingCredential = await credential.catch((error: unknown) => {
        end(current);
        throw error;
      });
      if (pairingCredential === null || attempt !== current) {
        end(current);
        return null;
      }
      current.phase = "pairing";
      origins.setPending(current.origin);
      return { origin: current.origin, pairingCredential };
    },
    async finish(id: string, paired: boolean) {
      const current = attempt;
      if (current?.id !== id) return false;
      const committed = paired && current.phase === "pairing" && !current.signal.aborted;
      if (committed) origins.add(current.origin);
      end(current);
      return committed;
    },
  };
}
