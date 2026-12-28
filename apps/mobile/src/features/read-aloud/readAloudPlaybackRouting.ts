import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { androidReadAloudPlayback, PlaybackController } from "./androidReadAloudPlayback";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { environmentSession, readEnvironmentScope } from "../../state/session";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
// fork(voice-controls) import-voice-catalog-playback
import { prepareCatalogPlayback } from "./voiceCatalogPlayback";
// fork(voice-controls) import-voice-catalog-transport
import { voiceCatalogCredentialRevision } from "./voiceCatalogTransport";
// fork(voice-controls) import-voice-catalog-selection
import {
  catalogVoice,
  voiceSelection,
  type MobileReadAloudSettings,
} from "./voiceCatalogSelection";

export type PlaybackSettings = MobileReadAloudSettings & {
  readonly previewConnection?: PreparedConnection;
};

export function catalogPlaybackRoute(
  connection: (id: EnvironmentId) => PreparedConnection | null,
  android: Pick<
    ReturnType<typeof androidReadAloudPlayback>,
    "bindPlaylistNavigation" | "backgroundReadingAllowed"
  >,
  controller: () => Pick<PlaybackController, "pause" | "resume">,
) {
  return (text: string, settings: PlaybackSettings, signal: AbortSignal, from?: number) => {
    if ((!settings.catalogVoice && !settings.legacyServerVoice) || !settings.environmentId)
      return undefined;
    const prepared = settings.previewConnection ?? connection(settings.environmentId);
    if (!prepared) throw new Error("Connect to the read-aloud environment.");
    const id = prepared.environmentId;
    const credentialRevision = voiceCatalogCredentialRevision(id);
    const initialCredentialRevision = appAtomRegistry.get(credentialRevision);
    const allowed = () => {
      if (
        connection(id) !== prepared ||
        !readEnvironmentScope(id, AuthOrchestrationOperateScope) ||
        appAtomRegistry.get(credentialRevision) !== initialCredentialRevision
      )
        return false;
      if (settings.previewConnection) return true;
      const preferences = appAtomRegistry.get(mobilePreferencesAtom);
      if (!AsyncResult.isSuccess(preferences) || preferences.waiting) return false;
      const selection = voiceSelection(
        preferences.value,
        prepared.environmentId,
        settings.projectId,
      );
      if (!selection) return !preferences.value.readAloud && Boolean(settings.legacyServerVoice);
      return JSON.stringify(catalogVoice(selection)) === JSON.stringify(settings.catalogVoice);
    };
    return prepareCatalogPlayback({
      bindNavigation: android.bindPlaylistNavigation,
      prepared,
      text,
      settings,
      signal,
      allowed,
      watch(listener) {
        const cleanups = [
          appAtomRegistry.subscribe(mobilePreferencesAtom, listener),
          appAtomRegistry.subscribe(credentialRevision, listener),
          appAtomRegistry.subscribe(environmentSession.preparedConnectionValueAtom(id), listener),
          appAtomRegistry.subscribe(environmentSession.sessionStateAtom(id), listener),
        ];
        return () => {
          for (const cleanup of cleanups) cleanup();
        };
      },
      ...(from === undefined ? {} : { from }),
      backgroundAllowed: () => android.backgroundReadingAllowed(settings),
      paused: () => controller().pause(),
      resume: () => {
        void controller().resume();
      },
    });
  };
}
