import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { sameAssistantTarget } from "../voice-controls/assistant/assistantTarget";

export type AlertReader = {
  /** The conversation whose new replies are read aloud. */
  readonly listening: ScopedThreadRef | null;
  readonly speaking: boolean;
};

const RETRY_MS = 2_000;

/** An alert sound takes audio focus, so it must not play over the app's own speech. */
export function completionAlertTiming(reader: AlertReader, ref: ScopedThreadRef) {
  if (sameAssistantTarget(reader.listening, ref)) return "skip";
  return reader.speaking ? "wait" : "now";
}

export function createReadingAlerts(ports: {
  readonly reader: () => AlertReader;
  /** Must also run in the background, where React Native timers stop. */
  readonly later: (callback: () => void, delayMs: number) => void;
}) {
  return function deliver(ref: ScopedThreadRef, show: () => void) {
    const timing = completionAlertTiming(ports.reader(), ref);
    if (timing === "now") show();
    else if (timing === "wait") ports.later(() => deliver(ref, show), RETRY_MS);
  };
}
