import { useAtomValue } from "@effect/atom-react";
import { NavigationContext } from "@react-navigation/native";
import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts/readAloud";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";
import { useMemo, useContext } from "react";
import { Platform } from "react-native";
import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { serverEnvironment } from "../../state/server";
import { useThreadProjectId } from "./threadProject";
import {
  messageVoiceConflict,
  playbackSettings,
  selectionForEnvironment,
  type MobileReadAloudSettings,
  type VoiceCatalogSelection,
} from "./voiceCatalogSelection";
import { useVoiceCatalogSettings } from "./voiceCatalogSettings";

export function useThreadReadAloudSettings(
  environmentId: EnvironmentId,
  threadId: ThreadId | undefined,
) {
  const projectId = useThreadProjectId(environmentId, threadId);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const config = serverEnvironment.configValueAtom(environmentId);
  const server = useAtomValue(config);
  const gt = useGT();
  const navigation = useContext(NavigationContext);
  const {
    selection: environmentSelection,
    projectSelection,
    saveSelection,
    legacy,
  } = useVoiceCatalogSettings(environmentId, projectId);
  const selection = projectSelection ?? environmentSelection;
  const serverVoice =
    server?.environment.environmentId === environmentId
      ? server.settings.cloudTts.voiceId
      : undefined;
  const settings = useMemo(() => {
    if (!AsyncResult.isSuccess(preferences)) return DEFAULT_READ_ALOUD_SETTINGS;
    if (Platform.OS !== "android") return legacy ?? DEFAULT_READ_ALOUD_SETTINGS;
    return {
      ...playbackSettings(
        environmentId,
        legacy,
        selection,
        serverVoice,
        preferences.value.readAloudPlayback,
      ),
      ...(projectId ? { projectId } : {}),
    };
  }, [environmentId, preferences, legacy, selection, serverVoice, projectId]);

  const withVoice = (start: (voice: MobileReadAloudSettings) => void, reading = false) => {
    if (reading) return start(settings);
    const conflict =
      Platform.OS === "android" && messageVoiceConflict(legacy, selection, serverVoice);
    if (!conflict) return start(settings);
    if (!navigation) return;
    const apply = async (choice: VoiceCatalogSelection) => {
      if (
        !navigation.isFocused() ||
        appAtomRegistry.get(config) !== server ||
        appAtomRegistry.get(mobilePreferencesAtom) !== preferences
      )
        return;
      try {
        await saveSelection(choice);
      } catch {
        Dialog.alert(gt`Could not save read-aloud settings. Check the connection and try again.`);
        return;
      }
      const current = appAtomRegistry.get(mobilePreferencesAtom);
      if (
        !navigation.isFocused() ||
        appAtomRegistry.get(config) !== server ||
        !AsyncResult.isSuccess(current)
      )
        return;
      const saved = selectionForEnvironment(current.value.voiceCatalogSelections, environmentId);
      if (saved?.provider === choice.provider && saved.voice === choice.voice)
        start(
          playbackSettings(
            environmentId,
            legacy,
            saved,
            serverVoice,
            current.value.readAloudPlayback,
          ),
        );
    };
    Dialog.alert(
      gt`Which voice should read messages here?`,
      gt`Manual reading uses Android. Automatic reading uses ElevenLabs. Choose one for both. ElevenLabs receives text through this server and may charge for speech.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        { text: gt`System voices`, onPress: () => void apply(conflict.device) },
        { text: "ElevenLabs", onPress: () => void apply(conflict.server) },
      ],
    );
  };
  return { settings, withVoice };
}
