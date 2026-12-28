import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useCallback, useEffect, useSyncExternalStore } from "react";

import { uuidv4 } from "../../../lib/uuid";
import { savedRecordingFor } from "../core/savedRecording";
import { androidVoiceOverlay } from "./androidVoiceOverlay";
import { createAssistantRecovery } from "./assistantRecovery";
import { recordingFiles } from "./recordingFiles";
import { createSavedRecordings } from "./savedRecordings";

export const savedRecordings = createSavedRecordings(recordingFiles, {
  newId: uuidv4,
  now: Date.now,
});

export const assistantRecovery = androidVoiceOverlay
  ? createAssistantRecovery(androidVoiceOverlay, savedRecordings)
  : null;

export function useAssistantRecovery() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- either React root can recover thread audio while offline.
  useEffect(() => {
    const recover = () => void assistantRecovery?.threads();
    const listener = androidVoiceOverlay?.addListener("onInstantAssistant", recover);
    recover();
    return () => listener?.remove();
  }, []);
}

export function useSavedRecording(ref: ScopedThreadRef) {
  const { environmentId, threadId } = ref;
  return useSyncExternalStore(
    savedRecordings.subscribe,
    useCallback(
      () => savedRecordingFor(savedRecordings.getSnapshot(), { environmentId, threadId }),
      [environmentId, threadId],
    ),
  );
}
