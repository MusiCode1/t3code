import { readPreferences, preferencesAtom } from "../state/preferences.ts";
import { appAtomRegistry } from "../state/registry.ts";
import { getNativeVoice } from "../state/voice.ts";
import { currentAppState, onAppStateChange } from "./deviceSignals.ts";

// The native flag is shared by the foreground setting and dictation.
let holders = 0;
let stopWatching: (() => void) | undefined;

function reconcile() {
  getNativeVoice().setKeepAwake(holders > 0 && currentAppState() === "active");
}

export function keepScreenAwake(): () => void {
  holders++;
  if (holders === 1) {
    stopWatching = onAppStateChange(reconcile);
    reconcile();
  }
  return () => {
    holders--;
    if (holders > 0) return;
    stopWatching?.();
    stopWatching = undefined;
    reconcile();
  };
}

export function installScreenWakeLock(): () => void {
  let release: (() => void) | undefined;
  const sync = () => {
    if (readPreferences().keepScreenOn) release ??= keepScreenAwake();
    else {
      release?.();
      release = undefined;
    }
  };
  const unsubscribe = appAtomRegistry.subscribe(preferencesAtom, sync);
  sync();
  return () => {
    unsubscribe();
    release?.();
  };
}
