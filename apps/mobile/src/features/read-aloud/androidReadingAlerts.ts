import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

import {
  scheduleAndroidNotificationGrace,
  setAndroidAlertsQuiet,
} from "../agent-awareness/androidNotifications";
import { activeGlobalReadAloud } from "./globalReadAloud";
import { readAloudController } from "./playback";
import { createReadingAlerts, type AlertReader } from "./readingAlerts";

function reader(): AlertReader {
  const active = activeGlobalReadAloud.getSnapshot();
  const playback = active?.session.getSnapshot().playback;
  const { status } = readAloudController.getSnapshot();
  return {
    listening: active?.enabled ? active.ref : null,
    speaking:
      (playback?.requested === true && (playback.waiting || playback.currentText !== undefined)) ||
      status === "loading" ||
      status === "playing",
  };
}

const deliver = createReadingAlerts({ reader, later: scheduleAndroidNotificationGrace });

export function showAlertAfterReading(environmentId: string, threadId: string, show: () => void) {
  deliver(
    { environmentId: EnvironmentId.make(environmentId), threadId: ThreadId.make(threadId) },
    show,
  );
}

/** Pushed alerts are posted natively, so Android needs to know when a conversation is read aloud. */
export function installQuietAlertsWhileReading(): () => void {
  const sync = () => setAndroidAlertsQuiet(activeGlobalReadAloud.getSnapshot() !== null);
  sync();
  const unsubscribe = activeGlobalReadAloud.subscribe(sync);
  return () => {
    unsubscribe();
    setAndroidAlertsQuiet(false);
  };
}
