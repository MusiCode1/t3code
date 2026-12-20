import {
  decideVoiceEvent,
  type VoiceControlState,
  type VoiceEffect,
  type VoiceEvent,
} from "./core/voiceControls";

export function dispatchVoiceEvent(
  state: VoiceControlState,
  event: VoiceEvent,
  adapters: Readonly<Record<VoiceEffect, () => void>>,
) {
  for (const effect of decideVoiceEvent(state, event)) adapters[effect]();
}
