import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useCallback, useSyncExternalStore } from "react";

import { uuidv4 } from "../../../lib/uuid";
import { savedRecordingFor } from "../core/savedRecording";
import { recordingFiles } from "./recordingFiles";
import { createSavedRecordings } from "./savedRecordings";

export const savedRecordings = createSavedRecordings(recordingFiles, {
  newId: uuidv4,
  now: Date.now,
});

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
