import { useIsFocused, useNavigation } from "@react-navigation/native";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useLocale } from "gt-react-native";
import { useEffectEvent, useLayoutEffect, useSyncExternalStore } from "react";

import { readEnvironmentScope, useEnvironmentScopeDenied } from "../../state/session";
import { rememberReadMode } from "../voice-controls/io/readModeThread";
import { activeGlobalReadAloud } from "./globalReadAloud";
import { readAloudController } from "./playback";
import { createEnvironmentReadAloudSession } from "./readAloudEnvironment";
import { createReadAloudThreadControls } from "./readAloudThreadControls";

export const enqueueReadAloudSelection = activeGlobalReadAloud.enqueueSelection;
const detached = createReadAloudThreadControls();

export function useReadAloudThreadSession(
  ref: ScopedThreadRef,
  threadTitle: string,
  projectTitle: string | undefined,
) {
  const gt = useGT();
  const locale = useLocale();
  const focused = useIsFocused();
  const navigation = useNavigation();
  const { environmentId, threadId } = ref;
  const denied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const controls = useSyncExternalStore(
    activeGlobalReadAloud.subscribe,
    () => activeGlobalReadAloud.controlsFor(ref) ?? detached,
  );
  const snapshot = useSyncExternalStore(controls.subscribe, controls.getSnapshot);
  const open = useEffectEvent((target: ScopedThreadRef, language: string, changed: () => void) =>
    createEnvironmentReadAloudSession({
      ref: target,
      locale: language,
      labels: {
        codeBlock: gt`Code block`,
        codeBlockWithLang: (lang: string) => gt`Code block in ${{ language: lang }}`,
        image: gt`Image`,
        link: gt`Link`,
      },
      changed,
    }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focus attaches the screen to the app's reader and releases idle sessions
  useLayoutEffect(() => {
    if (!focused || denied || !navigation.isFocused()) return;
    const target = { environmentId, threadId };
    return activeGlobalReadAloud.focus({
      ref: target,
      threadTitle,
      projectTitle,
      player: readAloudController,
      canOperate: () => readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
      forget: () => rememberReadMode(target, false),
      open: (changed) => open(target, locale, changed),
    });
  }, [environmentId, threadId, focused, navigation, locale, denied, threadTitle, projectTitle]);

  return { controls, snapshot, denied };
}
