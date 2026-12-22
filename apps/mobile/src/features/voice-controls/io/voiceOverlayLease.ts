import type { OverlaySnapshot } from "./androidVoiceOverlay";

export type OverlayFailure =
  | "overlay-permission"
  | "microphone-permission"
  | "notifications-permission"
  | "unavailable";

interface OverlayPorts {
  readonly prepare: (
    needsMicrophone: boolean,
    signal: AbortSignal,
  ) => Promise<"ready" | OverlayFailure>;
  readonly start: (snapshot: OverlaySnapshot) => Promise<boolean>;
  readonly stop: (sessionId: string | undefined, cancelReturn: boolean) => Promise<void>;
}

export function createVoiceOverlayLease(ports: OverlayPorts) {
  let active = false;
  let attempt: AbortController | null = null;
  let startingNative = false;
  let sessionId: string | undefined;

  return {
    active: () => active,
    opening: () => attempt !== null,
    async open(options: {
      readonly snapshot: OverlaySnapshot;
      readonly valid: () => boolean;
      readonly ready: () => void;
      readonly changed: (status: "opening" | "active" | OverlayFailure) => void;
    }) {
      if (attempt || active) return;
      const request = new AbortController();
      attempt = request;
      sessionId = options.snapshot.sessionId;
      const finish = (status: "active" | OverlayFailure) => {
        if (attempt !== request) return;
        attempt = null;
        startingNative = false;
        active = status === "active";
        options.changed(status);
        if (active) options.ready();
      };
      options.changed("opening");
      try {
        const prepared = await ports.prepare(
          options.snapshot.microphoneService !== false,
          request.signal,
        );
        if (attempt !== request) return;
        if (prepared !== "ready" || !options.valid()) {
          finish(prepared === "ready" ? "unavailable" : prepared);
          return;
        }
        startingNative = true;
        const started = await ports.start(options.snapshot);
        if (attempt !== request) return;
        if (started && !options.valid()) {
          await ports.stop(options.snapshot.sessionId, true);
          finish("unavailable");
          return;
        }
        finish(started ? "active" : "unavailable");
      } catch {
        finish("unavailable");
      }
    },
    stop(cancelReturn = true) {
      const stoppedSession = sessionId;
      const stopNative = active || startingNative;
      attempt?.abort();
      attempt = null;
      active = false;
      startingNative = false;
      sessionId = undefined;
      if (stopNative) void ports.stop(stoppedSession, cancelReturn).catch(() => undefined);
    },
  };
}
