import type { OverlaySnapshot } from "./androidVoiceOverlay";

interface OverlayPorts {
  readonly prepare: (needsMicrophone: boolean) => Promise<"ready" | "settings" | "unavailable">;
  readonly start: (snapshot: OverlaySnapshot) => Promise<boolean>;
  readonly stop: () => Promise<void>;
  readonly canDraw: () => Promise<boolean>;
}

export function createVoiceOverlayLease(ports: OverlayPorts) {
  let epoch = 0;
  let active = false;
  let opening = false;
  let awaitingSettings = false;

  return {
    active: () => active,
    opening: () => opening || awaitingSettings,
    async open(options: {
      readonly snapshot: OverlaySnapshot;
      readonly valid: () => boolean;
      readonly ready: () => void;
      readonly changed: (status: "opening" | "settings" | "active" | "unavailable") => void;
    }) {
      if (opening || active) return;
      const attempt = ++epoch;
      opening = true;
      options.changed("opening");
      try {
        const prepared = await ports.prepare(options.snapshot.microphoneService !== false);
        if (attempt !== epoch) return;
        if (prepared === "settings") {
          awaitingSettings = true;
          options.changed("settings");
          return;
        }
        if (prepared !== "ready" || !options.valid()) {
          options.changed("unavailable");
          return;
        }
        const started = await ports.start(options.snapshot);
        if (attempt !== epoch) return;
        if (started && !options.valid()) {
          await ports.stop();
          if (attempt === epoch) options.changed("unavailable");
          return;
        }
        active = started;
        options.changed(started ? "active" : "unavailable");
        if (started) options.ready();
      } catch {
        if (attempt === epoch) options.changed("unavailable");
      } finally {
        if (attempt === epoch) opening = false;
      }
    },
    async settingsResult() {
      if (!awaitingSettings) return null;
      awaitingSettings = false;
      return ports.canDraw().catch(() => false);
    },
    stop() {
      const stopNative = active || opening;
      epoch++;
      active = false;
      opening = false;
      awaitingSettings = false;
      if (stopNative) void ports.stop().catch(() => undefined);
    },
  };
}
