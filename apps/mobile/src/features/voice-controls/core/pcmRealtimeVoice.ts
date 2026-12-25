import type { VoiceOperationError, VoiceTransport } from "@t3tools/contracts";

export type PcmVoicePhase =
  | "idle"
  | "microphone"
  | "loading"
  | "connecting"
  | "connected"
  | "stopping"
  | "error";

export type PcmVoiceFailure =
  | VoiceOperationError["reason"]
  | "microphone"
  | "connection"
  | "provider";

export interface PcmVoiceState {
  readonly phase: PcmVoicePhase;
  readonly muted: boolean;
  readonly failure: PcmVoiceFailure | null;
}

export const initialPcmVoiceState: PcmVoiceState = {
  phase: "idle",
  muted: false,
  failure: null,
};

export type PcmVoiceEvent =
  | { readonly type: "start" }
  | { readonly type: "loading" }
  | { readonly type: "connecting" }
  | { readonly type: "connected" }
  | { readonly type: "toggleMute" }
  | { readonly type: "stopping" }
  | { readonly type: "stopped"; readonly failure?: PcmVoiceFailure | undefined };

export function reducePcmVoice(state: PcmVoiceState, event: PcmVoiceEvent): PcmVoiceState {
  switch (event.type) {
    case "start":
      return { phase: "microphone", muted: false, failure: null };
    case "loading":
      return state.phase === "microphone" ? { ...state, phase: "loading" } : state;
    case "connecting":
      return state.phase === "loading" ? { ...state, phase: "connecting" } : state;
    case "connected":
      return state.phase === "connecting" ? { ...state, phase: "connected" } : state;
    case "toggleMute":
      return state.phase === "connected" || state.phase === "connecting"
        ? { ...state, muted: !state.muted }
        : state;
    case "stopping":
      return { ...state, phase: "stopping", muted: false };
    case "stopped":
      return {
        phase: event.failure === undefined ? "idle" : "error",
        muted: false,
        failure: event.failure ?? null,
      };
  }
}

/** True when this client can open a live call for a server-advertised transport. */
export function supportsLiveVoiceTransport(
  transport: VoiceTransport | undefined,
  capabilities: { readonly isAndroid: boolean; readonly hasPcmEngine: boolean },
): boolean {
  if (transport === "webrtc") return true;
  return transport === "pcm" && capabilities.isAndroid && capabilities.hasPcmEngine;
}
