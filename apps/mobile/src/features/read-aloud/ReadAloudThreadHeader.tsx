import { useIsFocused, useNavigation } from "@react-navigation/native";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useLocale } from "gt-react-native";
import { useEffectEvent, useLayoutEffect, useSyncExternalStore, type ComponentProps } from "react";
import { Platform } from "react-native";

import { readEnvironmentScope } from "../../state/session";
import { ThreadHeader } from "../threads/ThreadHeader";
import { createEnvironmentReadAloudSession } from "./readAloudEnvironment";
import {
  readAloudEnabled,
  sameReadAloudThread,
  type ReadAloudThreadControls,
} from "./readAloudThreadControls";

let activeOwner: { dispose(): void } | undefined;

export function ReadAloudThreadHeader(props: {
  readonly thread: ScopedThreadRef | undefined;
  readonly controls: ReadAloudThreadControls;
  readonly canOperate: boolean;
  readonly header: ComponentProps<typeof ThreadHeader>;
}) {
  if (Platform.OS !== "android" || !props.thread) return <ThreadHeader {...props.header} />;
  return <AndroidReadAloudThreadHeader {...props} thread={props.thread} />;
}

function AndroidReadAloudThreadHeader(props: {
  readonly thread: ScopedThreadRef;
  readonly controls: ReadAloudThreadControls;
  readonly canOperate: boolean;
  readonly header: ComponentProps<typeof ThreadHeader>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const focused = useIsFocused();
  const navigation = useNavigation();
  const { controls } = props;
  const { environmentId, threadId } = props.thread;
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
    const owner = {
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

  const view =
    focused && snapshot && sameReadAloudThread(snapshot.ref, props.thread) ? snapshot : null;
  const enabled = view !== null && readAloudEnabled(view.state);
  return (
    <ThreadHeader
      {...props.header}
      readAloudActions={
        view
          ? [
              {
                accessibilityLabel: enabled ? gt`Turn off read aloud` : gt`Turn on read aloud`,
                icon: "headphones",
                selected: enabled,
                disabled: !enabled && !props.canOperate,
                onPress: () => view.invoke("toggle"),
              },
            ]
          : []
      }
    />
  );
}
