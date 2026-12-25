import * as Schema from "effect/Schema";
import { ThreadId } from "./baseSchemas.ts";

const SessionDescription = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(64_000));

export const VoiceCallInput = Schema.Struct({
  threadId: ThreadId,
  callId: Schema.String.check(Schema.isUUID()),
});
export const VoiceStartInput = Schema.Struct({
  ...VoiceCallInput.fields,
  /** WebRTC offer. Omit it for a provider whose transport is `pcm`. */
  offer: Schema.optionalKey(SessionDescription),
  language: Schema.optionalKey(
    Schema.String.check(
      Schema.isMaxLength(35),
      Schema.isPattern(/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i),
    ),
  ),
});
export const VoiceStartResult = Schema.Struct({
  callId: VoiceCallInput.fields.callId,
  /** Answers `offer`. A `pcm` call has none; its audio runs on `VOICE_AUDIO_PATH`. */
  answer: Schema.optionalKey(SessionDescription),
});

/** fork(realtime-voice) voice-transports: `webrtc` exchanges session descriptions; `pcm` carries audio over `VOICE_AUDIO_PATH`. */
export type VoiceTransport = "webrtc" | "pcm";

/**
 * Audio of a started `pcm` call, with `threadId` and `callId` in the query. Binary frames are mono
 * little-endian PCM16: 16 kHz from the client, 24 kHz from the server. Text frames are
 * `VoiceAudioEvent`. A client that has nothing to say keeps sending silence.
 */
export const VOICE_AUDIO_PATH = "/ws/voice-call";
export const VOICE_AUDIO_MAX_FRAME_BYTES = 32_000;

export const VoiceAudioEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("ready") }),
  /** The user interrupted: drop audio that has not played yet. */
  Schema.Struct({ type: Schema.Literal("clear") }),
]);
export type VoiceAudioEvent = typeof VoiceAudioEvent.Type;

/** How a client talks to a driver's voice, or undefined when the server does not offer it. */
export function realtimeVoiceTransport(
  capabilities: {
    readonly codexRealtimeVoice?: boolean | undefined;
    readonly realtimeVoice?: Readonly<Record<string, string>> | undefined;
  },
  driver: string,
): VoiceTransport | undefined {
  const transport = capabilities.realtimeVoice?.[driver];
  if (transport === "webrtc" || transport === "pcm") return transport;
  return driver === "codex" && capabilities.codexRealtimeVoice === true ? "webrtc" : undefined;
}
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
        return "The provider could not load this thread for voice.";
      case "already-started":
        return "A voice call is already open for this thread.";
      case "runtime-policy":
        return "The selected thread mode cannot be enforced for voice.";
      case "signaling":
        return "The provider could not establish the voice connection.";
    }
  }
}
