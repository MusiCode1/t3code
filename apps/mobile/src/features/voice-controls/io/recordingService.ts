import { PermissionsAndroid, Platform } from "react-native";

import { androidVoiceOverlay, type RecordingServiceLabels } from "./androidVoiceOverlay";

let operation = 0;
let held = false;

/** Holds the microphone while the screen is locked. Only a visible app may start it. */
export const recordingService = {
  held: () => held,
  async start(labels: RecordingServiceLabels): Promise<boolean> {
    const current = ++operation;
    const started =
      (await androidVoiceOverlay?.startRecordingService?.(labels).catch(() => false)) ?? false;
    if (current !== operation) return false;
    held = started;
    return started;
  },
  stop() {
    operation++;
    held = false;
    void androidVoiceOverlay?.stopRecordingService?.().catch(() => undefined);
  },
};

/** The service runs without this permission, but its notification would stay hidden. */
export async function requestRecordingNotification() {
  if (Platform.OS !== "android" || Number(Platform.Version) < 33) return;
  await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS).catch(
    () => undefined,
  );
}
