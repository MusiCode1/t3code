import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

import {
  continuesPress,
  primaryButtonForKeyCode,
  primaryButtonKeyCodes,
  type ButtonPress,
  type PrimaryButton,
} from "@t3tools/client-runtime/voice-controls/primaryButton";

type ButtonRoute = "basic" | "screen" | "full";

interface NativeMediaButtons {
  buttonRoute(): Promise<ButtonRoute>;
  reserveRecording(id: string, handsFree: boolean): void;
  cancelReservation(id: string): void;
  freshPress(at: number): boolean;
  listen(keyCodes: readonly number[], recordingReady: boolean, busy: boolean): Promise<boolean>;
  stop(): Promise<void>;
  playCue(name: "on" | "off" | "rejected"): Promise<void>;
  addListener(
    event: "onButton",
    listener: (event: { readonly keyCode: number; readonly at: number }) => void,
  ): { remove(): void };
}

const native =
  Platform.OS === "android"
    ? requireOptionalNativeModule<NativeMediaButtons>("T3MediaButtons")
    : null;

export async function buttonRoute(): Promise<ButtonRoute> {
  return native?.buttonRoute?.().catch(() => "basic" as const) ?? "basic";
}

let reservation = 0;

export function reserveRecordingFocus(handsFree = false) {
  const id = String(++reservation);
  native?.reserveRecording(id, handsFree);
  return () => native?.cancelReservation(id);
}

export const mediaButtonsAvailable = native !== null;

interface Claim {
  recordingReady: boolean;
  transitioning: boolean;
  readonly keyCodes: readonly number[];
  readonly onPress: (button: PrimaryButton) => void;
}

const claims: Claim[] = [];
let lastPress: ButtonPress | undefined;
let subscription: { remove(): void } | undefined;

function applyLatestClaim() {
  if (!native) return;
  const claim = claims.at(-1);
  if (!claim) {
    subscription?.remove();
    subscription = undefined;
    lastPress = undefined;
    void native.stop().catch(() => {});
    return;
  }
  subscription ??= native.addListener("onButton", ({ keyCode, at }) => {
    const button = primaryButtonForKeyCode(keyCode);
    if (!button || !native.freshPress(at)) return;
    const press = { button, at };
    const repeated = continuesPress(lastPress, press);
    lastPress = press;
    if (!repeated) claims.at(-1)?.onPress(button);
  });
  void native.listen(claim.keyCodes, claim.recordingReady, claim.transitioning).catch(() => {});
}

/** The latest claim receives the buttons; releasing it returns them to the one before. */
export function claimMediaButtons(buttons: readonly PrimaryButton[], onPress: Claim["onPress"]) {
  const claim = {
    recordingReady: false,
    transitioning: false,
    keyCodes: buttons.flatMap(primaryButtonKeyCodes),
    onPress,
  };
  claims.push(claim);
  applyLatestClaim();
  const release = () => {
    const index = claims.indexOf(claim);
    if (index === -1) return;
    claims.splice(index, 1);
    applyLatestClaim();
  };
  return {
    release,
    setRecordingReady(ready: boolean, transitioning = false) {
      if (claim.recordingReady === ready && claim.transitioning === transitioning) return;
      claim.transitioning = transitioning;
      claim.recordingReady = ready;
      if (claims.at(-1) === claim) applyLatestClaim();
    },
  };
}

export function playButtonCue(name: "on" | "off" | "rejected") {
  void native?.playCue(name).catch(() => {});
}
