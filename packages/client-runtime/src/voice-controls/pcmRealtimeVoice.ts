import type { VoiceCallEnd, VoiceCallFailure } from "./voiceCall.ts";

export type PcmVoicePhase =
  | "idle"
  | "microphone"
  | "loading"
  | "connecting"
  | "connected"
  | "stopping"
  | "error";

export interface PcmVoiceState {
  readonly phase: PcmVoicePhase;
  readonly muted: boolean;
  readonly failure: VoiceCallFailure | null;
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
  | VoiceCallEnd;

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
