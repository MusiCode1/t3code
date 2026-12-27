import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  Pressable,
  ScrollView,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText } from "../../../components/ui/AppText";
import { useUiLanguage } from "../../../i18n";
import { useAppearancePreferences } from "../../settings/appearance/AppearancePreferencesProvider";
import { appAtomRegistry } from "../../../state/atom-registry";
import {
  addAssistantLaunchListener,
  addAssistantPanelDismissedListener,
  androidVoiceOverlay,
  type AssistantPanelModel,
} from "../io/androidVoiceOverlay";
import {
  loadAssistantPin,
  readForegroundVoice,
  saveAssistantPin,
  useAssistantPin,
  type AssistantMode,
} from "./androidAssistant";
import { openAssistantThread } from "./assistantNavigation";
import {
  assistantLauncherStatus,
  sameAssistantTarget,
  selectAssistantTarget,
} from "./assistantTarget";

import { assistantDestinationsAtom } from "./assistantDestinations";
import "../io/assistantPanelRefresh";

export function AndroidAssistantHost() {
  const [open, setOpen] = useState(false);
  const nativePanel = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consume cold and warm Android assistant invocations once
  useEffect(() => {
    const native = androidVoiceOverlay;
    if (!native?.takeAssistantLaunch) return;
    let mounted = true;
    const consume = () => {
      if (AppState.currentState !== "active") return;
      void (async () => {
        const selection = await native.takeAssistantSelection?.();
        if (!mounted || AppState.currentState !== "active") return;
        if (selection) {
          const ref = {
            environmentId: EnvironmentId.make(selection.environmentId),
            threadId: ThreadId.make(selection.threadId),
          };
          const target = selectAssistantTarget(
            appAtomRegistry.get(assistantDestinationsAtom).targets,
            ref,
          );
          if (
            !target ||
            (selection.mode !== "open" && (target.blocked || !target[selection.mode]))
          ) {
            setOpen(true);
            return;
          }
          setOpen(false);
          openAssistantThread(ref, selection.mode === "open" ? undefined : selection.mode);
          return;
        }
        const launch = await native.takeAssistantLaunch?.();
        if (!launch || !mounted || AppState.currentState !== "active") return;
        const active = readForegroundVoice();
        if (active) openAssistantThread(active, "resume");
        else {
          await loadAssistantPin();
          if (mounted && AppState.currentState === "active") setOpen(true);
        }
      })().catch(() => undefined);
    };
    const foreground = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        void loadAssistantPin();
        consume();
      }
      if (state === "background" && !nativePanel.current) setOpen(false);
    });
    const request = addAssistantLaunchListener(consume);
    const dismissed = addAssistantPanelDismissedListener(() => {
      nativePanel.current = false;
      setOpen(false);
    });
    void loadAssistantPin();
    consume();
    return () => {
      mounted = false;
      foreground.remove();
      request?.remove();
      dismissed?.remove();
    };
  }, []);
  return open ? (
    <AssistantLauncher
      claimNativePanel={() => {
        if (nativePanel.current) return false;
        nativePanel.current = true;
        return true;
      }}
      releaseNativePanel={() => {
        nativePanel.current = false;
      }}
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
  readonly claimNativePanel: () => boolean;
  readonly releaseNativePanel: () => void;
  readonly activate: (ref: ScopedThreadRef, mode?: AssistantMode) => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { direction } = useUiLanguage();
  const { themeAppearance } = useAppearancePreferences();
  const [nativeStatus, setNativeStatus] = useState<"idle" | "active" | "failed">("idle");
  const pin = useAssistantPin();
  const { isReady, statuses, targets } = useAtomValue(assistantDestinationsAtom);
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

  const target = selectAssistantTarget(targets, selected ?? pin);
  const status = assistantLauncherStatus(isReady, statuses, targets.length > 0);
  const empty =
    status === "loading"
      ? gt`Loading conversation…`
      : status === "denied"
        ? gt`Limited permissions`
        : gt`No connected conversations`;
  const model: AssistantPanelModel = {
    targets:
      status === "targets"
        ? targets.map((candidate) => ({
            ...candidate,
            initial: sameAssistantTarget(candidate, target ?? null),
          }))
        : [],
    appearance: themeAppearance,
    direction,
    title: gt`T3 Code assistant`,
    blocked: gt`Open the conversation to continue`,
    live: gt`Start voice`,
    read: gt`Read aloud`,
    pin: gt`Pin to assistant`,
    unpin: gt`Unpin from assistant`,
    choose: gt`Choose conversation`,
    close: gt`Close`,
    empty,
  };
  const publishNative = useEffectEvent((snapshot: string, presentation: typeof nativeStatus) => {
    const next = JSON.parse(snapshot) as AssistantPanelModel;
    const native = androidVoiceOverlay;
    if (presentation === "active") {
      void native?.updateAssistantPanel?.(next)?.catch(() => undefined);
      return;
    }
    if (
      !native?.showAssistantPanel ||
      presentation !== "idle" ||
      next.targets.length === 0 ||
      AppState.currentState !== "active" ||
      !props.claimNativePanel()
    )
      return;
    const failed = () => {
      props.releaseNativePanel();
      setNativeStatus("failed");
    };
    void native
      .showAssistantPanel(next)
      .then((shown) => {
        if (shown) setNativeStatus("active");
        else failed();
      })
      .catch(failed);
  });
  const panelSnapshot = JSON.stringify(model);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the system chooser current as connection, authorization and conversations change
  useEffect(() => {
    publishNative(panelSnapshot, nativeStatus);
  }, [panelSnapshot, nativeStatus]);
  if (nativeStatus === "active") return null;
  const targetsReady = status === "targets";
  return (
    <View
      accessibilityViewIsModal
      className="absolute inset-0 justify-end bg-black/50 px-3"
      style={{ paddingBottom: insets.bottom + 12, direction }}
    >
      <View className="mx-auto max-h-[75%] w-full max-w-[316px] rounded-3xl bg-card p-3">
        <ScrollView bounces={false} contentContainerClassName="gap-2">
          <View className="flex-row items-center gap-2">
            <AppText accessibilityRole="header" className="flex-1 text-lg font-semibold">
              {choosing ? model.choose : model.title}
            </AppText>
            <LauncherButton label={model.close} action={close} />
          </View>
          {targetsReady && target && !choosing ? (
            <>
              <LauncherConversation
                title={target.title}
                environment={target.environmentLabel}
                action={() => props.activate(target)}
              />
              {target.blocked ? (
                <AppText accessibilityLiveRegion="polite" className="text-foreground-secondary">
                  {model.blocked}
                </AppText>
              ) : (
                <View className="flex-row flex-wrap gap-2">
                  {target.live ? (
                    <LauncherButton
                      label={model.live}
                      tone="live"
                      action={() => props.activate(target, "live")}
                    />
                  ) : null}
                  {target.read ? (
                    <LauncherButton
                      label={model.read}
                      tone="read"
                      action={() => props.activate(target, "read")}
                    />
                  ) : null}
                </View>
              )}
              <LauncherButton
                label={sameAssistantTarget(pin, target) ? model.unpin : model.pin}
                action={() => {
                  setSelected(target);
                  void saveAssistantPin(sameAssistantTarget(pin, target) ? null : target);
                }}
              />
              <LauncherButton label={model.choose} action={() => setChoosing(true)} />
            </>
          ) : targetsReady ? (
            targets.map((candidate) => (
              <LauncherConversation
                key={JSON.stringify([candidate.environmentId, candidate.threadId])}
                title={candidate.title}
                environment={candidate.environmentLabel}
                action={() => {
                  setSelected(candidate);
                  setChoosing(false);
                }}
              />
            ))
          ) : (
            <View className="flex-row items-center gap-2">
              {status === "loading" ? <ActivityIndicator /> : null}
              <AppText
                accessibilityLiveRegion="polite"
                className="flex-1 text-foreground-secondary"
              >
                {empty}
              </AppText>
            </View>
          )}
        </ScrollView>
      </View>
    </View>
  );
}

function LauncherConversation(props: {
  readonly title: string;
  readonly environment: string;
  readonly action: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.action}
      className="min-h-12 justify-center rounded-2xl bg-secondary px-3 py-2 active:opacity-70"
    >
      <AppText className="font-semibold" numberOfLines={2}>
        {props.title}
      </AppText>
      <AppText className="text-sm text-foreground-secondary" numberOfLines={1}>
        {props.environment}
      </AppText>
    </Pressable>
  );
}

function LauncherButton(props: {
  readonly label: string;
  readonly action: () => void;
  readonly tone?: "live" | "read";
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.action}
      className={
        props.tone === "live"
          ? "min-h-12 flex-1 justify-center rounded-2xl bg-primary px-2 active:opacity-70"
          : props.tone === "read"
            ? "min-h-12 flex-1 justify-center rounded-2xl bg-primary/15 px-2 active:opacity-70"
            : "min-h-12 justify-center rounded-2xl px-3 active:opacity-70"
      }
    >
      <AppText
        className={
          props.tone === "live"
            ? "text-center font-semibold text-primary-foreground"
            : "text-center font-semibold"
        }
      >
        {props.label}
      </AppText>
    </Pressable>
  );
}
