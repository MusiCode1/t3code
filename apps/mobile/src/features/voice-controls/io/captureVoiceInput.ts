import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { voiceInputBlocksSubmission } from "@t3tools/client-runtime/voice-input";

import {
  createVoiceInputTarget,
  type VoiceInputSession,
} from "../../voice-input/voiceInputSession";
import type { SavedRecordings } from "./savedRecordings";
import type { CapturedRecording } from "@t3tools/client-runtime/voice-controls/voiceRecording";
import type { PhoneAssistantContext } from "@t3tools/contracts/composerContext";

/** Records one voice message for `target`. Only cancelling it deletes the audio. */
export async function captureVoiceInput(options: {
  readonly session: VoiceInputSession;
  readonly recordings: SavedRecordings;
  readonly owner: string;
  readonly target: ScopedThreadRef;
  readonly assistant?: PhoneAssistantContext | undefined;
  readonly signal: AbortSignal;
  readonly allowBackground: () => boolean;
  readonly onRecordingCreated?: (id: string) => void;
  readonly onStarted: () => void;
}): Promise<CapturedRecording | null> {
  const { session, recordings, owner, target, signal } = options;
  let id: string | undefined;
  let captured: CapturedRecording | null = null;
  await session.start({
    ...createVoiceInputTarget(
      owner,
      () => "",
      () => {},
      { start: 0, end: 0 },
    ),
    allowBackground: options.allowBackground,
    savesRecording: true,
    async recordingHandler(uri, { interrupted }) {
      id ??= recordings.begin(target, uri, options.assistant);
      recordings.finish(id, uri);
      captured = { id, interrupted: interrupted === true };
      return "cancelled";
    },
  });
  const active = () => {
    const { ownerKey, state } = session.getSnapshot();
    return ownerKey === owner && voiceInputBlocksSubmission(state);
  };
  const uri = session.recordingUri;
  if (active() && uri && !signal.aborted) {
    id ??= recordings.begin(target, uri, options.assistant);
    options.onRecordingCreated?.(id);
    options.onStarted();
  }
  if (active() && !signal.aborted) {
    await new Promise<void>((resolve) => {
      const close = () => {
        unsubscribe();
        signal.removeEventListener("abort", close);
        resolve();
      };
      const unsubscribe = session.subscribe(() => {
        if (!active()) close();
      });
      signal.addEventListener("abort", close, { once: true });
    });
  }
  if (signal.aborted) {
    if (id) recordings.remove(id);
    return null;
  }
  if (!captured && id && uri) {
    recordings.finish(id, uri);
    captured = { id, interrupted: true };
  }
  return captured;
}

/** Discards the recording in progress. Resolves once the microphone is free. */
export async function cancelVoiceInput(session: VoiceInputSession, owner: string) {
  const active = session.getSnapshot();
  if (active.ownerKey !== owner) return;
  if (active.state.phase === "recording") {
    await session.controller.interruptRecording({ message: "" });
  } else {
    session.cancel(owner);
  }
}

/** Ends the recording in progress and leaves it for the user to send, play or delete. */
export async function saveVoiceInput(session: VoiceInputSession, owner: string) {
  const active = session.getSnapshot();
  if (active.ownerKey !== owner) return;
  if (active.state.phase === "recording") await session.controller.stopInterrupted();
  else if (active.state.phase === "preparing") session.cancel(owner);
}
