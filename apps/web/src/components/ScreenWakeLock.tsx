import { useEffect, useSyncExternalStore } from "react";

import { useClientSettings } from "../hooks/useSettings";
import { keepScreenAwake } from "../lib/screenWakeLock";
import { readAloudController } from "../speech/readAloud";

function readingAloud(): boolean {
  const { status } = readAloudController.getSnapshot();
  return status === "loading" || status === "playing";
}

export function ScreenWakeLock() {
  const keepScreenOn = useClientSettings((settings) => settings.keepScreenOn);
  const reading = useSyncExternalStore(readAloudController.subscribe, readingAloud, () => false);
  const enabled = keepScreenOn || reading;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Holds the browser screen wake lock for the current foreground activity.
  useEffect(() => (enabled ? keepScreenAwake(window) : undefined), [enabled]);
  return null;
}
