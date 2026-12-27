import { useAtomValue } from "@effect/atom-react";
import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts/readAloud";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mobilePreferencesAtom } from "../../state/preferences";
import { Platform } from "react-native";
import { useMemo } from "react";
// fork(voice-controls) import-voice-catalog-selection
import { playbackOptions } from "./voiceCatalogSelection";

/** The saved read-aloud settings, or the defaults until preferences load. */
export function useReadAloudSettings() {
  const preferences = useAtomValue(mobilePreferencesAtom);
  return useMemo(() => {
    if (!AsyncResult.isSuccess(preferences)) return DEFAULT_READ_ALOUD_SETTINGS;
    const base = preferences.value.readAloud ?? DEFAULT_READ_ALOUD_SETTINGS;
    const options = preferences.value.readAloudPlayback;
    return Platform.OS === "android" && options ? { ...base, ...playbackOptions(options) } : base;
  }, [preferences]);
}
