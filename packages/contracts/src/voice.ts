import * as Schema from "effect/Schema";
import { ThreadId } from "./baseSchemas.ts";

const SessionDescription = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(64_000));

export const VoiceCallInput = Schema.Struct({
  threadId: ThreadId,
  callId: Schema.String.check(Schema.isUUID()),
});
export const VoiceStartInput = Schema.Struct({
  ...VoiceCallInput.fields,
  offer: SessionDescription,
  language: Schema.optionalKey(
    Schema.String.check(
      Schema.isMaxLength(35),
      Schema.isPattern(/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i),
    ),
  ),
});
export const VoiceStartResult = Schema.Struct({
  callId: VoiceCallInput.fields.callId,
  answer: SessionDescription,
});
export const VoiceCallEvent = Schema.Struct({
  status: Schema.Literals(["started", "closed", "error"]),
});
export type VoiceCallInput = typeof VoiceCallInput.Type;
export type VoiceStartInput = typeof VoiceStartInput.Type;
export type VoiceStartResult = typeof VoiceStartResult.Type;
export type VoiceCallEvent = typeof VoiceCallEvent.Type;

export class VoiceOperationError extends Schema.TaggedError<VoiceOperationError>()(
  "VoiceOperationError",
  {
    reason: Schema.Literals([
      "unavailable",
      "not-idle",
      "not-loaded",
      "already-started",
      "signaling",
      "runtime-policy",
    ]),
  },
) {
  static withCause(reason: VoiceOperationError["reason"], cause: unknown): VoiceOperationError {
    const error = new VoiceOperationError({ reason });
    // The RPC only encodes the reason; the server keeps the cause for diagnostics.
    Object.defineProperty(error, "cause", { value: cause, configurable: true, writable: true });
    return error;
  }

  override get message(): string {
    switch (this.reason) {
      case "unavailable":
        return "Voice is unavailable for this thread.";
      case "not-idle":
        return "Wait for the thread to become idle before starting voice.";
      case "not-loaded":
        return "Codex could not load this thread for voice.";
      case "already-started":
        return "A voice call is already open for this thread.";
      case "runtime-policy":
        return "The selected thread mode cannot be enforced for Codex voice.";
      case "signaling":
        return "Codex could not establish the voice connection.";
    }
  }
}
