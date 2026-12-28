import { realtimeVoiceTransport } from "@t3tools/contracts/voice";
import type { VoiceOperationError, VoiceTransport } from "@t3tools/contracts/voice";

import type { VoiceDisplayInput } from "./voiceState.ts";

export type VoiceCallFailure =
  | VoiceOperationError["reason"]
  | "microphone"
  | "connection"
  | "provider";

export type VoiceCallEnd =
  | { readonly type: "stopping" }
  | { readonly type: "stopped"; readonly failure?: VoiceCallFailure | undefined };

export function resolveLiveVoiceTransport(
  capabilities: Parameters<typeof realtimeVoiceTransport>[0],
  driver: string,
  hasAndroidPcmVoice: boolean,
): VoiceTransport | undefined {
  const transport = realtimeVoiceTransport(capabilities, driver);
  return transport === "pcm" && !hasAndroidPcmVoice ? undefined : transport;
}

// During reconnect, the call still owning the microphone must receive mute and stop.
export function activeVoiceTransport(
  advertised: VoiceTransport | undefined,
  pcm: VoiceDisplayInput["livePhase"],
  webrtc: VoiceDisplayInput["livePhase"],
): VoiceTransport | undefined {
  if (pcm !== "idle" && pcm !== "error") return "pcm";
  if (webrtc !== "idle" && webrtc !== "error") return "webrtc";
  return advertised;
}
