import { voiceInputBlocksSubmission } from "@t3tools/client-runtime/voice-input";

import {
  createVoiceInputTarget,
  type VoiceInputSession,
} from "../../voice-input/voiceInputSession";

export async function captureVoiceInput(
  session: VoiceInputSession,
  owner: string,
  signal: AbortSignal,
  current: () => boolean,
  allowBackground: () => boolean,
  onStarted: () => void,
) {
  let transcript: string | null = null;
  const target = createVoiceInputTarget(
    owner,
    () => (current() ? "" : null),
    (text) => {
      transcript = text.trim();
    },
    { start: 0, end: 0 },
  );
  await session.start({ ...target, allowBackground });
  onStarted();
  if (voiceInputBlocksSubmission(session.getSnapshot().state) && !signal.aborted) {
    await new Promise<void>((resolve) => {
      const close = () => {
        unsubscribe();
        signal.removeEventListener("abort", close);
        resolve();
      };
      const unsubscribe = session.subscribe(() => {
        if (!voiceInputBlocksSubmission(session.getSnapshot().state)) close();
      });
      signal.addEventListener("abort", close, { once: true });
    });
  }
  return transcript;
}

export async function cancelVoiceInput(session: VoiceInputSession, owner: string) {
  const active = session.getSnapshot();
  if (active.ownerKey !== owner) return;
  if (active.state.phase === "recording") {
    await session.controller.interruptRecording({ message: "" });
  } else {
    session.cancel(owner);
  }
}
