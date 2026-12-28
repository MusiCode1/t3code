import type { MessageId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import type { VoiceOperationError } from "@t3tools/contracts/voice";
import type * as DateTime from "effect/DateTime";
import type * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

import type {
  ProviderAdapterError,
  ProviderAdapterRuntimePolicy,
  ProviderAdapterTurnInput,
} from "./ProviderAdapter.ts";

/** fork(realtime-voice) server-audio: Audio of a call that runs through the server, as mono little-endian PCM16. */
export interface ProviderAdapterVoiceAudio {
  /** 16 kHz microphone audio. */
  readonly capture: (pcm: Uint8Array) => void;
  /** 24 kHz speech; "clear" drops what has not played yet. The latest listener wins. */
  readonly listen: (listener: (event: Uint8Array | "clear") => void) => () => void;
}

export interface ProviderAdapterRealtimeVoiceCall {
  /** Answers a WebRTC offer. */
  readonly answer?: string;
  /** Set when the client sends and receives audio through the server. */
  readonly audio?: ProviderAdapterVoiceAudio;
  readonly awaitTerminal: Effect.Effect<"closed" | "error">;
}

export interface ProviderAdapterVoiceHandoff {
  readonly nativeTurnId: string;
  readonly nativeItemId: string;
  readonly text: string;
  readonly startedAt: DateTime.Utc;
  readonly isCurrent: () => boolean;
  readonly register: (input: ProviderAdapterTurnInput) => Effect.Effect<void, ProviderAdapterError>;
}

export interface VoiceTranscriptIdentity {
  readonly messageId: MessageId;
  readonly turnItemId: TurnItemId;
}

export interface ProviderAdapterRealtimeVoice {
  /** The operation scope owns teardown of the native connection. */
  readonly start: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly offer?: string;
    readonly language?: string;
    readonly callId: string;
    readonly runtimePolicy: ProviderAdapterRuntimePolicy;
    readonly reconcileUserTranscript?: <A, E, R>(
      text: string,
      write: (existing: VoiceTranscriptIdentity | undefined) => Effect.Effect<A, E, R>,
      written: (result: A) => boolean,
    ) => Effect.Effect<A, E, R>;
    readonly adoptHandoff: (handoff: ProviderAdapterVoiceHandoff) => Effect.Effect<boolean>;
    readonly persistTranscript: (segment: {
      readonly id: string;
      readonly role: "user" | "assistant";
      readonly text: string;
    }) => Effect.Effect<void>;
  }) => Effect.Effect<
    ProviderAdapterRealtimeVoiceCall,
    ProviderAdapterError | VoiceOperationError,
    Scope.Scope
  >;
}
