import { useAtomValue } from "@effect/atom-react";
import { DEFAULT_READ_ALOUD_SETTINGS, type EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useMemo } from "react";
import { Platform } from "react-native";
import { mobilePreferencesAtom } from "../../state/preferences";
import { serverEnvironment } from "../../state/server";
import { playbackSettings, selectionForEnvironment } from "./voiceCatalogSelection";

export function useThreadReadAloudSettings(environmentId: EnvironmentId) {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const server = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const serverVoice =
    server?.environment.environmentId === environmentId
      ? server.settings.cloudTts.voiceId
      : undefined;
  return useMemo(() => {
    if (!AsyncResult.isSuccess(preferences)) return DEFAULT_READ_ALOUD_SETTINGS;
    const legacy = preferences.value.readAloud;
    if (Platform.OS !== "android") return legacy ?? DEFAULT_READ_ALOUD_SETTINGS;
    return playbackSettings(
      environmentId,
      legacy,
      selectionForEnvironment(preferences.value.voiceCatalogSelections, environmentId),
      serverVoice,
    );
  }, [environmentId, preferences, serverVoice]);
}
