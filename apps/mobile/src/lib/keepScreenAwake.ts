import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";

import { isAppActive, subscribeAppState } from "./appState";

export function keepScreenAwake(tag: string): () => void {
  const activation = activateKeepAwakeAsync(tag);
  void activation.catch(() => {});
  // Release after activation settles, even if the activity ends immediately.
  return () => void activation.then(() => deactivateKeepAwake(tag)).catch(() => {});
}

let nextForegroundLock = 0;

export function keepScreenAwakeWhileForeground(): () => void {
  let release: (() => void) | undefined;
  const reconcile = () => {
    if (isAppActive()) {
      release ??= keepScreenAwake(`foreground:${++nextForegroundLock}`);
    } else {
      release?.();
      release = undefined;
    }
  };
  const unsubscribe = subscribeAppState(reconcile);
  reconcile();
  return () => {
    unsubscribe();
    release?.();
  };
}
