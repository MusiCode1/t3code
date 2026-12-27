import { useIsFocused, useNavigation } from "@react-navigation/native";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useLocale } from "gt-react-native";
import { useEffectEvent, useLayoutEffect, useState, useSyncExternalStore } from "react";

import { readEnvironmentScope } from "../../state/session";
import { createEnvironmentReadAloudSession } from "./readAloudEnvironment";
import type { ReadAloudSelection } from "./readAloudText";
import { createReadAloudThreadControls, readAloudEnabled } from "./readAloudThreadControls";

let activeOwner:
  | {
      dispose(): void;
      enqueueSelection(ref: ScopedThreadRef, input: ReadAloudSelection): boolean;
    }
  | undefined;

export function enqueueReadAloudSelection(ref: ScopedThreadRef, input: ReadAloudSelection) {
  return activeOwner?.enqueueSelection(ref, input) ?? false;
}

export function useReadAloudThreadSession(ref: ScopedThreadRef) {
  const gt = useGT();
  const locale = useLocale();
  const focused = useIsFocused();
  const navigation = useNavigation();
  const [controls] = useState(createReadAloudThreadControls);
  const { environmentId, threadId } = ref;
  const snapshot = useSyncExternalStore(controls.subscribe, controls.getSnapshot);
  const open = useEffectEvent((ref: ScopedThreadRef, language: string, changed: () => void) =>
    createEnvironmentReadAloudSession({
      ref,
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- route focus owns the audio session; detach before the next screen can use it
  useLayoutEffect(() => {
    if (!focused || !navigation.isFocused()) return;
    activeOwner?.dispose();
    const ref = { environmentId, threadId };
    let refresh: (() => void) | undefined;
    const session = open(ref, locale, () => refresh?.());
    const binding = controls.bind(
      ref,
      session,
      () => navigation.isFocused(),
      () => readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
    );
    refresh = binding.refresh;
    const owner: NonNullable<typeof activeOwner> = {
      enqueueSelection(source, input) {
        if (
          refresh === undefined ||
          !navigation.isFocused() ||
          source.environmentId !== environmentId ||
          source.threadId !== threadId ||
          !readAloudEnabled(session.getSnapshot())
        )
          return false;
        if (readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
          session.enqueueSelection(input);
        return true;
      },
      dispose() {
        if (!refresh) return;
        refresh = undefined;
        binding.detach();
        session.dispose();
      },
    };
    activeOwner = owner;
    return () => {
      if (activeOwner === owner) activeOwner = undefined;
      owner.dispose();
    };
  }, [controls, environmentId, threadId, focused, navigation, locale]);

  return { controls, snapshot };
}
