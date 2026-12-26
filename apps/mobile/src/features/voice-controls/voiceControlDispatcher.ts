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

export function dispatchVoiceCommand(
  state: VoiceControlState,
  adapters: Readonly<Record<VoiceEffect, () => void>>,
) {
  if (!state.permitted || (!state.recording && state.mode !== "read")) return false;
  const effects = decideVoiceEvent(state, { type: "control", action: "record" });
  for (const effect of effects) adapters[effect]();
  return effects.length !== 0;
}
