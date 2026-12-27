import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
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
import { rootNavigationRef, whenRootNavigationReady } from "../../../lib/rootNavigation";
import { useAppearancePreferences } from "../../settings/appearance/AppearancePreferencesProvider";
import { appAtomRegistry } from "../../../state/atom-registry";
import { environmentPresentations } from "../../../state/presentation";
import { mobilePreferencesAtom } from "../../../state/preferences";
import { environmentProjects } from "../../../state/projects";
import { environmentThreadShells } from "../../../state/threads";
import {
  addAssistantLaunchListener,
  addAssistantPanelDismissedListener,
  androidVoiceOverlay,
  type AssistantPanelModel,
} from "../io/androidVoiceOverlay";
import {
  loadAssistantPin,
  readForegroundVoice,
  recordInForegroundVoice,
  saveAssistantPin,
  useAssistantPin,
  type AssistantMode,
} from "./androidAssistant";
import { openAssistantThread } from "./assistantNavigation";
import {
  pickAssistantProjectThread,
  resolveAssistantProjectStatus,
  type AssistantProjectRef,
} from "./assistantProjectThread";
import {
  assistantLauncherStatus,
  sameAssistantTarget,
  selectAssistantTarget,
} from "./assistantTarget";
import { createEmptyAssistantThread } from "./createAssistantThread";

import { assistantDestinationsAtom } from "./assistantDestinations";
import "../io/assistantPanelRefresh";

function configuredAssistantProject(): AssistantProjectRef | null {
  const result = appAtomRegistry.get(mobilePreferencesAtom);
  if (result._tag !== "Success") return null;
  return result.value.assistantProject ?? null;
}

async function openWithScreen(ref: ScopedThreadRef, mode?: AssistantMode) {
  const target = selectAssistantTarget(appAtomRegistry.get(assistantDestinationsAtom).targets, ref);
  if (target && (mode === "read" || mode === "resume")) {
    await androidVoiceOverlay
      ?.previewAssistantScreen?.(
        ref.environmentId,
        ref.threadId,
        [target.environmentLabel, target.title].join(" · "),
      )
      .catch(() => undefined);
    if (AppState.currentState !== "active") return;
  }
  openAssistantThread(ref, mode);
}

export function AndroidAssistantHost() {
  const [open, setOpen] = useState(false);
  const [directProject, setDirectProject] = useState<AssistantProjectRef | null>(null);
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
            setDirectProject(null);
            setOpen(true);
            return;
          }
          setDirectProject(null);
          setOpen(false);
          void openWithScreen(ref, selection.mode === "open" ? undefined : selection.mode);
          return;
        }
        const launch = await native.takeAssistantLaunch?.();
        if (!launch || !mounted || AppState.currentState !== "active") return;
        if (launch === "record") {
          setDirectProject(null);
          setOpen(!recordInForegroundVoice());
          return;
        }
        const active = readForegroundVoice();
        if (active) {
          setDirectProject(null);
          void openWithScreen(active, "resume");
          return;
        }
        const project = configuredAssistantProject();
        if (project) {
          setOpen(false);
          setDirectProject(project);
          return;
        }
        await loadAssistantPin();
        if (mounted && AppState.currentState === "active") {
          setDirectProject(null);
          setOpen(true);
        }
      })().catch(() => undefined);
    };
    const foreground = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        void loadAssistantPin();
        consume();
      }
      if (state === "background" && !nativePanel.current) {
        setOpen(false);
        setDirectProject(null);
      }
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

  if (directProject) {
    return (
      <AssistantProjectLauncher
        project={directProject}
        close={() => {
          setDirectProject(null);
          void androidVoiceOverlay?.returnToPreviousApp?.();
        }}
        openVoiceSettings={() => {
          setDirectProject(null);
          whenRootNavigationReady(() => {
            rootNavigationRef.navigate("SettingsVoice", { section: "assistant" });
          });
        }}
        activate={(ref) => {
          setDirectProject(null);
          void openWithScreen(ref, "read");
        }}
      />
    );
  }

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
        void openWithScreen(ref, mode);
      }}
    />
  ) : null;
}

function AssistantProjectLauncher(props: {
  readonly project: AssistantProjectRef;
  readonly close: () => void;
  readonly openVoiceSettings: () => void;
  readonly activate: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { direction } = useUiLanguage();
  const { isReady, statuses } = useAtomValue(assistantDestinationsAtom);
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const threads = useAtomValue(environmentThreadShells.threadShellsAtom);
  const [createError, setCreateError] = useState(false);
  const launchingRef = useRef(false);

  const envId = EnvironmentId.make(props.project.environmentId);
  const environmentStatus = statuses.get(envId);
  const projectRecord = projects.find(
    (candidate) =>
      candidate.environmentId === props.project.environmentId &&
      candidate.id === props.project.projectId,
  );
  const config = presentations.get(envId)?.serverConfig ?? null;
  const canRead = Boolean(
    config &&
    config.environment.capabilities.cloudVoiceSynthesis === true &&
    config.runDispatchProvenance === true,
  );
  const status = resolveAssistantProjectStatus({
    catalogReady: isReady,
    environmentStatus,
    projectExists: Boolean(projectRecord),
    canRead,
  });

  const { close, activate } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Android Back dismisses this launcher
  useEffect(() => {
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      close();
      return true;
    });
    return () => listener.remove();
  }, [close]);

  const launchNow = useEffectEvent(() => {
    if (launchingRef.current || status !== "ready") return;
    launchingRef.current = true;
    setCreateError(false);
    const picked = pickAssistantProjectThread({
      project: props.project,
      threads,
      nowMs: Date.now(),
    });
    if (picked.kind === "existing") {
      activate({
        environmentId: picked.thread.environmentId,
        threadId: picked.thread.id,
      });
      return;
    }
    void createEmptyAssistantThread(props.project).then((created) => {
      launchingRef.current = false;
      if (created) activate(created);
      else setCreateError(true);
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- open or create the configured project's thread as soon as the environment is ready
  useEffect(() => {
    if (status === "ready") launchNow();
  }, [status]);

  const message = createError
    ? gt`Could not open a conversation in this project.`
    : status === "loading" || status === "ready"
      ? projectRecord
        ? gt`In project ${{ project: projectRecord.title }}`
        : gt`Connecting…`
      : status === "offline"
        ? gt`Server is unavailable right now.`
        : status === "denied"
          ? gt`Limited permissions`
          : status === "unsupported"
            ? gt`Read aloud is unavailable for this server.`
            : gt`The configured assistant project was not found.`;

  const isFailed = createError || (status !== "loading" && status !== "ready");

  return (
    <View
      accessibilityViewIsModal
      className="absolute inset-0 justify-end bg-black/50 px-3"
      style={{ paddingBottom: insets.bottom + 12, direction }}
    >
      <View className="mx-auto w-full max-w-[316px] gap-3 rounded-3xl bg-card p-4">
        <View className="flex-row items-center gap-2">
          <AppText accessibilityRole="header" className="flex-1 text-lg font-semibold">
            {isFailed ? gt`Assistant unavailable` : gt`Opening conversation`}
          </AppText>
          <LauncherButton label={gt`Close`} action={close} />
        </View>
        <View className="flex-row items-center gap-2">
          {!isFailed ? <ActivityIndicator /> : null}
          <AppText accessibilityLiveRegion="polite" className="flex-1 text-foreground-secondary">
            {message}
          </AppText>
        </View>
        {!isFailed ? (
          <AppText className="text-xs text-foreground-secondary">
            {gt`Microphone stays off until you tap.`}
          </AppText>
        ) : (
          <View className="flex-row flex-wrap gap-2">
            <LauncherButton
              label={gt`Retry`}
              tone="read"
              action={() => {
                launchingRef.current = false;
                setCreateError(false);
                launchNow();
              }}
            />
            <LauncherButton label={gt`Open settings`} action={props.openVoiceSettings} />
          </View>
        )}
      </View>
    </View>
  );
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
