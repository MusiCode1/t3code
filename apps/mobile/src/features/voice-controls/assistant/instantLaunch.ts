import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import type { InstantRequest } from "../io/androidVoiceOverlay";
import type { AssistantAudio } from "../io/savedRecordings";

export async function bindInstantLaunch(
  launch: InstantRequest,
  ports: {
    signal: AbortSignal;
    current: () => boolean;
    target: () => Promise<ScopedThreadRef | null>;
    claim: () => Promise<AssistantAudio | null>;
    retain: (file: AssistantAudio, target: ScopedThreadRef | null) => boolean;
    activate: (target: ScopedThreadRef, launch: InstantRequest) => void;
  },
) {
  const current = () => !ports.signal.aborted && ports.current();
  if (!launch.captured || !current()) return;
  const recording = launch.mode === "record" || launch.mode === "sentence";
  let file: AssistantAudio | null = null;
  const release = () => {
    if (file) ports.retain(file, null);
    file = null;
  };
  ports.signal.addEventListener("abort", release, { once: true });
  try {
    if (recording) {
      file = await ports.claim();
      if (!file || !current()) return;
    }
    const target = await ports.target();
    if (!target || !current()) return;
    if (file) {
      const claimed = file;
      file = null;
      if (!ports.retain(claimed, target) || !current()) return;
      ports.activate(target, { ...launch, recordingId: claimed.id });
    } else {
      ports.activate(target, launch);
    }
    return true;
  } finally {
    ports.signal.removeEventListener("abort", release);
    release();
  }
}
