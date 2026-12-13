import { useIsFocused, useNavigation } from "@react-navigation/native";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useLocale } from "gt-react-native";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
} from "react";
import { Platform, View } from "react-native";
import { AppText } from "../../components/ui/AppText";
import { ThreadHeader } from "../threads/ThreadHeader";
import { createEnvironmentReadAloudSession } from "./readAloudEnvironment";
import type { ReadAloudSessionState } from "./readAloudSession";

let activeOwner: { dispose(): void } | undefined;
const OFF: ReadAloudSessionState = { controller: { kind: "off" }, failure: null, playback: null };

export function ReadAloudThreadHeader(props: {
  readonly thread: ScopedThreadRef | undefined;
  readonly header: ComponentProps<typeof ThreadHeader>;
}) {
  if (Platform.OS !== "android" || !props.thread) return <ThreadHeader {...props.header} />;
  return <AndroidReadAloudThreadHeader thread={props.thread} header={props.header} />;
}

function AndroidReadAloudThreadHeader(props: {
  readonly thread: ScopedThreadRef;
  readonly header: ComponentProps<typeof ThreadHeader>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const focused = useIsFocused();
  const navigation = useNavigation();
  const [store] = useState(() => {
    let snapshot = OFF;
    const listeners = new Set<() => void>();
    return {
      get: () => snapshot,
      publish(next: ReadAloudSessionState) {
        snapshot = next;
        for (const listener of listeners) listener();
      },
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
  });
  const state = useSyncExternalStore(store.subscribe, store.get);
  const session = useRef<ReturnType<typeof createEnvironmentReadAloudSession> | null>(null);
  const { environmentId, threadId } = props.thread;
  const labels = {
    codeBlock: gt`Code block`,
    codeBlockWithLang: (lang: string) => gt`Code block in ${{ language: lang }}`,
    image: gt`Image`,
    link: gt`Link`,
  };
  const open = useEffectEvent((thread: ScopedThreadRef, language: string) =>
    createEnvironmentReadAloudSession({
      ref: thread,
      locale: language,
      labels,
      changed: () => {
        const current = session.current;
        if (current) store.publish(current.getSnapshot());
      },
    }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focus owns one audio consumer; AppState backgrounding does not end this route's session
  useEffect(() => {
    if (!focused || !navigation.isFocused()) return;
    activeOwner?.dispose();
    const next = open({ environmentId, threadId }, locale);
    session.current = next;
    activeOwner = next;
    store.publish(next.getSnapshot());
    return () => {
      if (session.current === next) session.current = null;
      if (activeOwner === next) activeOwner = undefined;
      next.dispose();
    };
  }, [environmentId, threadId, focused, navigation, locale, store]);

  const kind = state.controller.kind;
  const enabled = kind === "starting" || kind === "pending" || kind === "active";
  const failure = state.failure;
  const status =
    failure === "authorization"
      ? gt`Reconnect with permission to use read aloud.`
      : failure === "configuration"
        ? gt`Configure read aloud in Settings → Voice.`
        : failure === "rejected-key"
          ? gt`The read-aloud API key was rejected. Check Settings → Voice.`
          : failure === "recording"
            ? gt`Read aloud stopped for recording.`
            : failure === "timeout"
              ? gt`Read aloud timed out. Turn it on to try again.`
              : failure === "input"
                ? gt`This text could not be read aloud.`
                : failure === "rate-limited"
                  ? gt`Read aloud reached the request limit. Turn it on to try again.`
                  : failure !== null
                    ? gt`Read aloud failed. Turn it on to try again.`
                    : kind === "unavailable"
                      ? state.controller.reason === "configuration"
                        ? gt`Configure read aloud in Settings → Voice.`
                        : state.controller.reason === "scope"
                          ? gt`This connection cannot use read aloud.`
                          : state.controller.reason === "capability"
                            ? gt`Update the environment to use read aloud.`
                            : gt`Read aloud is unavailable for this thread.`
                      : kind === "error"
                        ? gt`Read aloud could not start. Turn it on to try again.`
                        : kind === "starting" || kind === "pending"
                          ? gt`Preparing read aloud…`
                          : kind === "active"
                            ? state.playback?.rateLimited
                              ? gt`Read aloud is waiting for the request limit.`
                              : state.playback && !state.playback.requested
                                ? gt`Read aloud paused`
                                : state.playback?.waiting
                                  ? gt`Read aloud is waiting for the next segment.`
                                  : gt`Read aloud is on for new replies.`
                            : null;
  const actions = focused
    ? [
        {
          accessibilityLabel: enabled ? gt`Turn off read aloud` : gt`Turn on read aloud`,
          icon: "headphones" as const,
          selected: enabled,
          onPress: () => {
            if (navigation.isFocused()) session.current?.toggle();
          },
        },
      ]
    : [];
  const playback = state.playback;
  const header = (
    <ThreadHeader
      {...props.header}
      readAloudActions={actions}
      readAloudMenu={
        enabled
          ? {
              title: gt`Read aloud`,
              icon: "headphones",
              status: status ?? undefined,
              items: [
                {
                  id: "pause",
                  title:
                    playback?.requested === false ? gt`Resume read aloud` : gt`Pause read aloud`,
                  disabled: !playback,
                  onPress: () => {
                    if (playback?.requested === false) session.current?.play();
                    else session.current?.pause();
                  },
                },
                {
                  id: "previous",
                  title: gt`Previous read-aloud segment`,
                  disabled: !playback?.previous,
                  onPress: () => session.current?.previous(),
                },
                {
                  id: "next",
                  title: gt`Next read-aloud segment`,
                  disabled: !playback?.next,
                  onPress: () => session.current?.next(),
                },
                {
                  id: "off",
                  title: gt`Turn off read aloud`,
                  onPress: () => session.current?.toggle(),
                },
              ],
            }
          : undefined
      }
    />
  );
  return (
    <View>
      {header}
      {focused && status ? (
        <AppText className="border-b border-border-subtle bg-header px-4 py-2 text-sm text-foreground-muted">
          {status}
        </AppText>
      ) : null}
    </View>
  );
}
