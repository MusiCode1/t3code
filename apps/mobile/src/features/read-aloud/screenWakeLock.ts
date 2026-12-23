import { keepScreenAwakeWhileForeground } from "../../lib/keepScreenAwake";
import { appAtomRegistry } from "../../state/atom-registry";
import { keepScreenOnAtom } from "../../state/preferences";
import { readAloudController } from "./playback";

export function installScreenWakeLock(): () => void {
  let release: (() => void) | undefined;
  const reconcile = () => {
    const { status } = readAloudController.getSnapshot();
    if (appAtomRegistry.get(keepScreenOnAtom) || status === "loading" || status === "playing") {
      release ??= keepScreenAwakeWhileForeground();
    } else {
      release?.();
      release = undefined;
    }
  };
  const stopPreferences = appAtomRegistry.subscribe(keepScreenOnAtom, reconcile);
  const stopPlayback = readAloudController.subscribe(reconcile);
  reconcile();
  return () => {
    stopPreferences();
    stopPlayback();
    release?.();
  };
}
