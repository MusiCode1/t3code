import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  projectVoice,
  selectionForEnvironment,
  withProjectVoice,
  type VoiceCatalogSelection,
} from "./voiceCatalogSelection";

export type { VoiceCatalogSelection } from "./voiceCatalogSelection";

/** With a `projectId`, reads and saves only the voice that replaces its environment's. */
export function useVoiceCatalogSettings(
  environmentId: EnvironmentId | null,
  projectId?: ProjectId | null,
) {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const save = useAtomCommand(saveMobilePreferences);
  const selection = AsyncResult.isSuccess(preferences)
    ? selectionForEnvironment(preferences.value.voiceCatalogSelections, environmentId)
    : undefined;
  const projectSelection = AsyncResult.isSuccess(preferences)
    ? projectVoice(preferences.value, environmentId, projectId)
    : undefined;
  return {
    selection,
    projectSelection,
    async saveProjectSelection(
      selection: VoiceCatalogSelection | null,
      existing?: ReadonlySet<ProjectId>,
    ) {
      if (
        !environmentId ||
        !projectId ||
        !AsyncResult.isSuccess(preferences) ||
        preferences.waiting
      )
        throw new Error("Read-aloud preferences are unavailable.");
      const result = await save({
        transform: (current) => ({
          projectVoiceSelections: withProjectVoice(
            current.projectVoiceSelections,
            environmentId,
            projectId,
            selection,
            existing,
          ),
        }),
      });
      if (result._tag !== "Success") throw new Error("Could not save read-aloud preferences.");
    },
    legacy: AsyncResult.isSuccess(preferences) ? preferences.value.readAloud : undefined,
    async saveSelection(selection: VoiceCatalogSelection) {
      if (!environmentId || !AsyncResult.isSuccess(preferences) || preferences.waiting)
        throw new Error("Read-aloud preferences are unavailable.");
      const result = await save({
        transform: (current) => ({
          voiceCatalogSelections: { ...current.voiceCatalogSelections, [environmentId]: selection },
        }),
      });
      if (result._tag !== "Success") throw new Error("Could not save read-aloud preferences.");
    },
  };
}
