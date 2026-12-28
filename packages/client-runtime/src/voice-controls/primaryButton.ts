import { voiceButtons, type VoiceControlAction, type VoiceControlState } from "./voiceControls.ts";

// Android key codes. Headsets alternate between play and pause for one physical button.
const KEY_CODES = {
  playPause: [85, 79, 126, 127],
  next: [87],
  previous: [88],
  fastForward: [90],
  rewind: [89],
  stop: [86],
  record: [130],
} as const;

export type PrimaryButton = keyof typeof KEY_CODES;

export const PRIMARY_BUTTONS = Object.keys(KEY_CODES) as ReadonlyArray<PrimaryButton>;

export function isPrimaryButton(value: unknown): value is PrimaryButton {
  return PRIMARY_BUTTONS.some((button) => button === value);
}

export function primaryButtonKeyCodes(button: PrimaryButton): readonly number[] {
  return KEY_CODES[button];
}

export function primaryButtonForKeyCode(keyCode: number): PrimaryButton | undefined {
  return PRIMARY_BUTTONS.find((button) => primaryButtonKeyCodes(button).includes(keyCode));
}

const BURST_GAP_MS = 400;

export interface ButtonPress {
  readonly button: PrimaryButton;
  readonly at: number;
}

/** Some remotes report a held button as a burst of short presses. */
export function continuesPress(previous: ButtonPress | undefined, next: ButtonPress): boolean {
  return previous?.button === next.button && next.at - previous.at < BURST_GAP_MS;
}

export type PrimaryPressDecision =
  | { readonly kind: "run"; readonly action: VoiceControlAction }
  | { readonly kind: "rejected" };

export function decidePrimaryPress(
  state: VoiceControlState,
  canOpenMicrophone: boolean,
): PrimaryPressDecision {
  const action = state.mode === "live" ? "mute" : "record";
  const enabled = voiceButtons(state).some((button) => button.action === action && button.enabled);
  const opensMicrophone = action === "record" && !state.recording;
  return enabled && (canOpenMicrophone || !opensMicrophone)
    ? { kind: "run", action }
    : { kind: "rejected" };
}
