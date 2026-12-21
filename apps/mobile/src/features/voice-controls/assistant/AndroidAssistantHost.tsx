import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { AppState, BackHandler, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText } from "../../../components/ui/AppText";
import { useDestinationThreadShells } from "../../../state/entities";
import { useEnvironments } from "../../../state/environments";
import { environmentPresentations } from "../../../state/presentation";
import { readEnvironmentScope } from "../../../state/session";
import { addAssistantLaunchListener, androidVoiceOverlay } from "../io/androidVoiceOverlay";
import {
  loadAssistantPin,
  readForegroundVoice,
  saveAssistantPin,
  useAssistantPin,
  type AssistantMode,
} from "./androidAssistant";
import { openAssistantThread } from "./assistantNavigation";
import { sameAssistantTarget, selectAssistantTarget } from "./assistantTarget";

export function AndroidAssistantHost() {
  const [open, setOpen] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consume cold and warm Android assistant invocations once
  useEffect(() => {
    const native = androidVoiceOverlay;
    if (!native?.takeAssistantLaunch) return;
    let mounted = true;
    const consume = () => {
      if (AppState.currentState !== "active") return;
      void native
        .takeAssistantLaunch?.()
        .then((launch) => {
          if (!launch || !mounted || AppState.currentState !== "active") return;
          const active = readForegroundVoice();
          if (active) openAssistantThread(active, "resume");
          else setOpen(true);
        })
        .catch(() => undefined);
    };
    const foreground = AppState.addEventListener("change", (state) => {
      if (state === "active") consume();
      if (state === "background") setOpen(false);
    });
    const request = addAssistantLaunchListener(consume);
    loadAssistantPin();
    consume();
    return () => {
      mounted = false;
      foreground.remove();
      request?.remove();
    };
  }, []);
  return open ? (
    <AssistantLauncher
      close={() => {
        setOpen(false);
        void androidVoiceOverlay?.returnToPreviousApp?.();
      }}
      activate={(ref, mode) => {
        setOpen(false);
        openAssistantThread(ref, mode);
      }}
    />
  ) : null;
}

function AssistantLauncher(props: {
  readonly close: () => void;
  readonly activate: (ref: ScopedThreadRef, mode?: AssistantMode) => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const pin = useAssistantPin();
  const { environments, isReady } = useEnvironments();
  const threads = useDestinationThreadShells();
  const providers = useAtomValue(environmentPresentations.providersByEnvironmentAtom);
  const { close } = props;
  const [selected, setSelected] = useState<ScopedThreadRef | null>(null);
  const [choosing, setChoosing] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Android Back dismisses this launcher before navigating the underlying stack
  useEffect(() => {
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      close();
      return true;
    });
    return () => listener.remove();
  }, [close]);

  const environmentsById = new Map(
    environments
      .filter(
        (environment) =>
          environment.connection.phase === "connected" &&
          readEnvironmentScope(environment.environmentId, AuthOrchestrationOperateScope),
      )
      .map((environment) => [environment.environmentId, environment]),
  );
  const targets = threads.flatMap((thread) => {
    const environment = environmentsById.get(thread.environmentId);
    const config = environment?.serverConfig;
    if (!environment || !config || thread.archivedAt || thread.deletedAt || thread.delegatedFrom) {
      return [];
    }
    return [
      {
        environmentId: thread.environmentId,
        threadId: thread.id,
        title: thread.title,
        environmentLabel: environment.label,
        blocked: thread.hasPendingApprovals || thread.hasPendingUserInput,
        read: config.environment.capabilities.cloudVoiceSynthesis && config.runDispatchProvenance,
        live:
          config.environment.capabilities.codexRealtimeVoice &&
          providers
            .get(thread.environmentId)
            ?.some(
              (provider) =>
                provider.instanceId === thread.modelSelection.instanceId &&
                provider.driver === "codex",
            ) === true,
      },
    ];
  });
  const target = selectAssistantTarget(targets, selected ?? pin);
  return (
    <View
      accessibilityViewIsModal
      className="absolute inset-0 justify-end bg-black/50 px-3"
      style={{ paddingBottom: insets.bottom + 12 }}
    >
      <View className="mx-auto max-h-[75%] w-full max-w-[316px] gap-2 rounded-3xl bg-card p-4">
        <AppText accessibilityRole="header" className="text-center text-lg font-semibold">
          {gt`T3 Code assistant`}
        </AppText>
        {target && !choosing ? (
          <>
            <LauncherButton
              label={`${target.environmentLabel} · ${target.title}`}
              action={() => props.activate(target)}
            />
            {target.blocked ? (
              <AppText accessibilityLiveRegion="polite">
                {gt`Open the conversation to continue`}
              </AppText>
            ) : (
              <View className="flex-row flex-wrap justify-center gap-2">
                {target.live ? (
                  <LauncherButton
                    label={gt`Start voice`}
                    action={() => props.activate(target, "live")}
                  />
                ) : null}
                {target.read ? (
                  <LauncherButton
                    label={gt`Read aloud`}
                    action={() => props.activate(target, "read")}
                  />
                ) : null}
              </View>
            )}
            <LauncherButton
              label={
                sameAssistantTarget(pin, target) ? gt`Unpin from assistant` : gt`Pin to assistant`
              }
              action={() => {
                setSelected(target);
                void saveAssistantPin(sameAssistantTarget(pin, target) ? null : target);
              }}
            />
            <LauncherButton label={gt`Choose conversation`} action={() => setChoosing(true)} />
          </>
        ) : targets.length > 0 ? (
          <ScrollView>
            {targets.map((candidate) => (
              <LauncherButton
                key={JSON.stringify([candidate.environmentId, candidate.threadId])}
                label={`${candidate.environmentLabel} · ${candidate.title}`}
                action={() => {
                  setSelected(candidate);
                  setChoosing(false);
                }}
              />
            ))}
          </ScrollView>
        ) : (
          <AppText accessibilityLiveRegion="polite">
            {isReady ? gt`No connected conversations` : gt`Loading conversation…`}
          </AppText>
        )}
        <LauncherButton label={gt`Close`} action={close} />
      </View>
    </View>
  );
}

export function LauncherButton(props: { readonly label: string; readonly action: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.action}
      className="min-h-12 justify-center rounded-xl bg-secondary px-3 active:opacity-70"
    >
      <AppText className="text-center" numberOfLines={2}>
        {props.label}
      </AppText>
    </Pressable>
  );
}
