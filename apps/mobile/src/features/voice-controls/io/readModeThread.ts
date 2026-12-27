import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { appAtomRegistry } from "../../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../../state/preferences";
import { sameAssistantTarget } from "../assistant/assistantTarget";

/** The one conversation left in read mode, so a restart returns to it. */
export function useReadModeRemembered(ref: ScopedThreadRef): boolean {
  return useAtomValue(
    mobilePreferencesAtom,
    (preferences) =>
      AsyncResult.isSuccess(preferences) &&
      sameAssistantTarget(preferences.value.readModeThread ?? null, ref),
  );
}

export function rememberReadMode(ref: ScopedThreadRef, reading: boolean) {
  void runAtomCommand(appAtomRegistry, saveMobilePreferences, {
    transform: ({ readModeThread }) => {
      if (reading === sameAssistantTarget(readModeThread ?? null, ref)) return {};
      const { environmentId, threadId } = ref;
      return { readModeThread: reading ? { environmentId, threadId } : null };
    },
  });
}
