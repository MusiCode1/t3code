import { CommandId, EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";

import type { VoiceTarget } from "@t3tools/client-runtime/voice-controls/voiceControls";
import { PhoneAssistantContext } from "@t3tools/contracts/composerContext";

export const SavedRecording = Schema.Struct({
  id: Schema.NonEmptyString,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  uri: Schema.NonEmptyString,
  startedAt: Schema.Number,
  durationMs: Schema.Number,
  /** "recording" survives only when the app died before the recording ended. */
  state: Schema.Literals(["recording", "saved"]),
  assistant: Schema.optionalKey(PhoneAssistantContext),
  transcript: Schema.optionalKey(Schema.String),
  // Reused by every attempt, so a message whose reply was lost is not posted twice.
  commandId: CommandId,
  messageId: MessageId,
});
export type SavedRecording = typeof SavedRecording.Type;

export interface RecordingAudio {
  readonly uri: string;
  readonly bytes: number;
  readonly modifiedAt: number | null;
}

/** What a new process can still use from a recording an earlier one left behind. */
export function recoverRecording(
  recording: SavedRecording,
  audio: RecordingAudio | null,
): SavedRecording | null {
  const hasAudio = audio !== null && audio.bytes > 0;
  if (!hasAudio && !recording.transcript) return null;
  if (recording.state === "saved") return recording;
  return {
    ...recording,
    state: "saved",
    durationMs: Math.max(
      recording.durationMs,
      (audio?.modifiedAt ?? recording.startedAt) - recording.startedAt,
    ),
  };
}

export function savedRecordingFor(
  recordings: ReadonlyArray<SavedRecording>,
  target: VoiceTarget,
): SavedRecording | undefined {
  return recordings.findLast(
    (recording) =>
      recording.state === "saved" &&
      recording.environmentId === target.environmentId &&
      recording.threadId === target.threadId,
  );
}
