import { resolveAssistantProjectStatus } from "./assistantProjectThread";
import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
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
  ExternalLaunch,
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
  type AssistantProjectRef,
} from "@t3tools/client-runtime/assistant-launch";
import {
  assistantLauncherStatus,
  sameAssistantTarget,
  selectAssistantTarget,
} from "./assistantTarget";
import { externalMode } from "@t3tools/client-runtime/assistant-launch";
import { playButtonCue } from "../io/androidMediaButtons";
import { microphoneGranted } from "../io/androidVoiceOverlay";
import { assistantRecovery, useAssistantRecovery } from "../io/savedRecordingStore";
import {
  assistantModelKey,
  createEmptyAssistantThread,
  matchesAssistantModel,
} from "./createAssistantThread";

import { primaryButtonKeyCodes } from "@t3tools/client-runtime/voice-controls/primaryButton";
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

async function recoveryTarget(project: AssistantProjectRef) {
  const picked = pickAssistantProjectThread({
    project,
    threads: appAtomRegistry.get(environmentThreadShells.threadShellsAtom),
    nowMs: Date.now(),
    reuseEmpty: matchesAssistantModel(project),
  });
  return picked.kind === "existing"
    ? { threadId: picked.thread.id, environmentId: picked.thread.environmentId }
    : createEmptyAssistantThread(project);
}

export function AndroidAssistantHost() {
  useAssistantRecovery();
  const [open, setOpen] = useState(false);
  const gt = useGT();
  const [directProject, setDirectProject] = useState<{
    project: AssistantProjectRef;
    fresh: boolean;
    external: ExternalLaunch | null;
  } | null>(null);
  const reject = useEffectEvent(() => {
    setDirectProject(null);
    playButtonCue("rejected");
    Alert.alert(
      gt`Assistant unavailable`,
      gt`Could not start voice. Check the assistant project, connection, microphone and floating window permissions, and Live support.`,
    );
  });
  const preferences = useAtomValue(mobilePreferencesAtom);
  const hydrated = preferences._tag !== "Initial";
  const settings = preferences._tag === "Success" ? preferences.value : null;
  const project = settings?.assistantProject;
  const destinations = useAtomValue(assistantDestinationsAtom);
  const ready =
    project && destinations.statuses.get(EnvironmentId.make(project.environmentId)) === "ready";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- recover only when the foreground app can bind saved audio to its own project.
  useEffect(() => {
    if (!project || !ready || !androidVoiceOverlay || !assistantRecovery) return;
    const key = assistantModelKey(project);
    const detach = assistantRecovery.attach({
      key,
      ready: () => {
        const current = configuredAssistantProject();
        return (
          AppState.currentState === "active" &&
          !!current &&
          assistantModelKey(current) === key &&
          appAtomRegistry
            .get(assistantDestinationsAtom)
            .statuses.get(EnvironmentId.make(project.environmentId)) === "ready"
        );
      },
      target: () => recoveryTarget(project),
    });
    const recover = () => void assistantRecovery?.projects();
    const listener = AppState.addEventListener("change", recover);
    const changed = androidVoiceOverlay.addListener("onInstantAssistant", recover);
    return () => {
      detach();
      listener.remove();
      changed.remove();
    };
  }, [project, ready]);
  const configuration = JSON.stringify({
    enabled: settings?.assistantExternal === true,
    locked: settings?.assistantLocked === true,
    default: settings?.assistantDefault ?? "record",
    quiet: settings?.assistantQuiet ?? 2000,
    project: settings?.assistantProject
      ? JSON.stringify([
          settings.assistantProject.environmentId,
          settings.assistantProject.projectId,
        ])
      : "",
    keys: settings?.primaryVoiceButton ? primaryButtonKeyCodes(settings.primaryVoiceButton) : [],
    title: gt`T3 Assistant`,
    opening: gt`Opening…`,
    connecting: gt`Connecting…`,
    recording: gt`Recording`,
    saved: gt`Recording saved`,
    sending: gt`Sending…`,
    ready: gt`Ready`,
    cancel: gt`Cancel`,
    send: gt`Send recording`,
    retry: gt`Try again`,
    failed: gt`Assistant unavailable`,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Android must know the opt-in before React starts.
  useEffect(() => {
    if (hydrated) androidVoiceOverlay?.configureAssistant?.(configuration);
  }, [hydrated, configuration]);
  const nativePanel = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consume cold and warm Android assistant invocations once
  useEffect(() => {
    const native = androidVoiceOverlay;
    if (!native?.takeAssistantLaunch || !hydrated) return;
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
        if (launch.command) {
          setDirectProject(null);
          setOpen(!recordInForegroundVoice());
          return;
        }
        const preferences = appAtomRegistry.get(mobilePreferencesAtom);
        const settings = preferences._tag === "Success" ? preferences.value : null;
        const mode = externalMode(
          launch.mode,
          settings?.assistantExternal === true,
          settings?.assistantDefault,
        );
        const external = mode ? new ExternalLaunch(mode, launch.deadline, () => reject()) : null;
        if (launch.mode && !external) void native.finishExternal?.(launch.deadline);
        const active = readForegroundVoice();
        if (!external && !launch.newThread && active) {
          setDirectProject(null);
          void openWithScreen(active, "resume");
          return;
        }
        const project = configuredAssistantProject();
        if (project) {
          if (
            external &&
            (!(await microphoneGranted()) ||
              !(await native.canDrawOverlays().catch(() => false)) ||
              !external.valid())
          ) {
            external.finish(false);
            return;
          }
          setOpen(false);
          setDirectProject({ project, fresh: launch.newThread, external });
          return;
        }
        external?.finish(false);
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
  }, [hydrated]);

  if (directProject) {
    return (
      <AssistantProjectLauncher
        project={directProject.project}
        fresh={directProject.fresh}
        external={directProject.external}
        close={() => {
          directProject.external?.finish(false, true);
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
          if (directProject.external)
            openAssistantThread(
              ref,
              directProject.external.mode === "live" ? "live" : "read",
              directProject.external,
            );
          else void openWithScreen(ref, "read");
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
  readonly fresh: boolean;
  readonly external: ExternalLaunch | null;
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
    canRead: props.external?.mode === "live" || canRead,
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
    if (props.external && !props.external.valid()) return props.external.finish(false);
    launchingRef.current = true;
    setCreateError(false);
    const picked = pickAssistantProjectThread({
      project: props.project,
      threads,
      newThread: props.fresh,
      reuseEmpty: matchesAssistantModel(props.project),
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
      if (props.external && (!created || !props.external.valid()))
        return props.external.finish(false);
      if (created) activate(created);
      else setCreateError(true);
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- open or create the configured project's thread as soon as the environment is ready
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      if (status === "ready") launchNow();
      else if (status !== "loading") props.external?.finish(false);
    });
    return () => {
      cancelled = true;
    };
  }, [status, props.external]);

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
          props.external ? null : (
            <AppText className="text-xs text-foreground-secondary">
              {gt`Microphone stays off until you tap.`}
            </AppText>
          )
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
