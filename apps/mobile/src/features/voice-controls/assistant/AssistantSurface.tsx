import { useAtomValue } from "@effect/atom-react";
import { useEffect, useRef, useState } from "react";
import {
  assistantStartsFresh,
  pickAssistantProjectThread,
} from "@t3tools/client-runtime/assistant-launch";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { mobilePreferencesAtom } from "../../../state/preferences";
import { environmentThreadDetails, environmentThreadShells } from "../../../state/threads";
import { environmentPresentations } from "../../../state/presentation";
import { markLaunchSettled } from "../../../lib/launchSettled";
import { androidVoiceOverlay, liveClockNow, type InstantRequest } from "../io/androidVoiceOverlay";
import {
  assistantModelKey,
  createEmptyAssistantThread,
  matchesAssistantModel,
} from "./createAssistantThread";
import { assistantDestinationsAtom } from "./assistantDestinations";
import { appAtomRegistry } from "../../../state/atom-registry";
import { assistantRecovery, useAssistantRecovery } from "../io/savedRecordingStore";
import { bindInstantLaunch } from "./instantLaunch";
import { readingHold } from "./readingHold";
import { cancelAssistantVoice, requestAssistantVoice, ExternalLaunch } from "./androidAssistant";
import type { ThreadVoiceControlsOptions } from "../threadVoiceControlsOptions";
import { useThreadVoiceControls } from "../useThreadVoiceControls";
import { resolveLiveVoiceTransport } from "@t3tools/client-runtime/voice-controls/voiceCall";
import { hasAndroidPcmVoice } from "../io/androidPcmVoice";

const native = androidVoiceOverlay;
const surfaceFocus = { isFocused: () => true };
function sameCapture(old: InstantRequest | null, next: InstantRequest | null) {
  return old?.id === next?.id && old?.captured === next?.captured;
}

export function AssistantSurface() {
  useAssistantRecovery();
  const prefs = useAtomValue(mobilePreferencesAtom);
  const settings = prefs._tag === "Success" ? prefs.value : null;
  const project = settings?.assistantProject;
  const destinations = useAtomValue(assistantDestinationsAtom);
  const shells = useAtomValue(environmentThreadShells.threadShellsAtom);
  const [request, setRequest] = useState<InstantRequest | null>(null);
  const [selection, setSelection] = useState<{
    target: ScopedThreadRef;
    launch: InstantRequest;
  } | null>(null);
  const started = useRef(0);
  const binding = useRef<AbortController | null>(null);
  const status = project
    ? destinations.statuses.get(EnvironmentId.make(project.environmentId))
    : "loading";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one React root per Android overlay, including later launches.
  useEffect(() => {
    markLaunchSettled();
    let revision = 0;
    const refresh = ({ cancelled }: { cancelled?: number } = {}) => {
      if (cancelled !== undefined) {
        if (started.current === cancelled) binding.current?.abort();
        cancelAssistantVoice(cancelled);
        setRequest((old) => (old?.id === cancelled ? null : old));
        setSelection((old) => (old?.launch.id === cancelled ? null : old));
      }
      revision += 1;
      const version = revision;
      void native?.instantRequest().then((next) => {
        if (version !== revision || (next && !native?.instantCurrent(next.id))) return;
        if (!next) {
          binding.current?.abort();
          cancelAssistantVoice(started.current);
          setSelection(null);
        }
        setRequest((old) => (sameCapture(old, next) ? old : next));
      });
    };
    const listener = native?.addListener("onInstantAssistant", refresh);
    refresh();
    return () => {
      revision += 1;
      binding.current?.abort();
      cancelAssistantVoice(started.current);
      listener?.remove();
    };
  }, []);
  const takeId = request?.mode === "record" ? request.id : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Android owns the microphone, so the app's reader follows its take.
  useEffect(() => {
    if (takeId === undefined) return;
    readingHold.begin(takeId);
    return () => readingHold.end(takeId);
  }, [takeId]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind native audio once after the server catalog synchronizes.
  useEffect(() => {
    if (
      !request ||
      !project ||
      !native ||
      !assistantRecovery ||
      started.current === request.id ||
      !native.instantCurrent(request.id)
    )
      return;
    const { id } = request;
    if (!settings.assistantExternal || assistantModelKey(project) !== request.project) {
      void native?.stop(request.session, true);
      return;
    }
    if (status !== "ready") {
      if (request.mode !== "live") return;
      const timer = setTimeout(() => {
        if (started.current !== id) {
          started.current = id;
          void native?.instantDone(id, true);
        }
      }, 10000);
      return () => clearTimeout(timer);
    }
    if (!request.captured) return;
    started.current = id;
    binding.current?.abort();
    const controller = new AbortController();
    binding.current = controller;
    const current = () => {
      const prefs = appAtomRegistry.get(mobilePreferencesAtom);
      return (
        started.current === id &&
        native.instantCurrent(id) &&
        prefs._tag === "Success" &&
        prefs.value.assistantExternal === true &&
        !!prefs.value.assistantProject &&
        assistantModelKey(prefs.value.assistantProject) === request.project &&
        appAtomRegistry
          .get(assistantDestinationsAtom)
          .statuses.get(EnvironmentId.make(project.environmentId)) === "ready"
      );
    };
    void bindInstantLaunch(request, {
      signal: controller.signal,
      current,
      claim: () => native.instantAudio(id),
      retain: assistantRecovery.retain,
      target: async () => {
        const picked = pickAssistantProjectThread({
          project,
          threads: shells,
          nowMs: Date.now(),
          newThread: assistantStartsFresh(settings.assistantRepeat, request.fresh, request.locked),
          reuseEmpty: request.locked ? () => false : matchesAssistantModel(project),
        });
        return picked.kind === "existing"
          ? { threadId: picked.thread.id, environmentId: picked.thread.environmentId }
          : createEmptyAssistantThread(project);
      },
      activate: (target, launch) => setSelection({ target, launch }),
    })
      .catch(() => false)
      .then((bound) => {
        if (binding.current === controller) binding.current = null;
        if (!bound && native.instantCurrent(id)) void native.instantDone(id, true);
      });
  }, [request, project, status, settings, shells]);
  const thread = shells.find(
    (t) =>
      t.id === selection?.target.threadId && t.environmentId === selection.target.environmentId,
  );
  if (!selection || !thread) return null;
  const destination = destinations.targets.find(
    (t) => t.threadId === thread.id && t.environmentId === thread.environmentId,
  );
  return (
    <Session
      key={thread.id}
      thread={thread}
      target={selection.target}
      launch={selection.launch}
      recording={request?.mode === "record" && !request.captured}
      connected={status === "ready"}
      allowed={!!destination}
      canRead={destination?.read === true}
      onNew={() => {
        if (!project || !native?.instantCurrent(selection.launch.id)) return;
        void createEmptyAssistantThread(project).then((target) => {
          if (target && native?.instantCurrent(selection.launch.id))
            setSelection({ target, launch: { ...selection.launch, mode: "read" } });
        });
      }}
    />
  );
}

function Session({
  thread,
  target,
  launch,
  recording,
  connected,
  allowed,
  canRead,
  onNew,
}: {
  thread: ThreadVoiceControlsOptions["thread"];
  target: ScopedThreadRef;
  launch: InstantRequest;
  recording: boolean;
  connected: boolean;
  allowed: boolean;
  canRead: boolean;
  onNew: () => void;
}) {
  const prefs = useAtomValue(mobilePreferencesAtom);
  const config = useAtomValue(environmentPresentations.presentationsAtom).get(
    thread.environmentId,
  )?.serverConfig;
  const provider = useAtomValue(environmentPresentations.providersByEnvironmentAtom)
    .get(thread.environmentId)
    ?.find((entry) => entry.instanceId === thread.modelSelection.instanceId);
  const queue = useAtomValue(environmentThreadDetails.queueWorkflowAtom(target));
  const activeThreadBusy = threadRuntimeIsActive(thread.runtime);
  const blocked = thread.hasPendingApprovals || thread.hasPendingUserInput;
  useThreadVoiceControls(
    {
      thread,
      threadRef: target,
      canOperate: allowed,
      canRead,
      connected,
      blocked,
      liveBlocked: blocked || activeThreadBusy,
      pendingRequest: blocked,
      activeThreadBusy,
      setupRunning: [thread.latestRun?.status, thread.runtime?.status].some(
        (s) => s === "preparing" || s === "starting",
      ),
      canSteerActiveTurn: queue?.canPromoteToSteer === true,
      followUpBehavior:
        prefs._tag === "Success" ? (prefs.value.followUpBehavior ?? "steer") : "steer",
      onModeChange: () => {},
      dismissKeyboard: () => {},
      liveTransport:
        config && provider
          ? resolveLiveVoiceTransport(
              config.environment.capabilities,
              provider.driver,
              hasAndroidPcmVoice,
            )
          : undefined,
      phoneControl: !launch.locked && config?.environment.capabilities.phoneControl === true,
      phoneAssistant: config?.environment.capabilities.phoneAssistant === true,
      surface: launch.session,
      assistantRecording: recording,
      ...(launch.locked ? {} : { onStartNewThread: onNew }),
    },
    true,
    surfaceFocus,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hand off one launch to the mounted conversation controller.
  useEffect(() => {
    if (!native?.instantCurrent(launch.id)) return;
    const external =
      launch.mode === "read"
        ? undefined
        : new ExternalLaunch(
            launch.mode === "live" ? "live" : "record",
            liveClockNow() + 30000,
            () => {},
            launch.id,
            launch.recordingId,
          );
    requestAssistantVoice({
      ref: target,
      surface: true,
      wakeWord: launch.wakeWord,
      skipAppAccess: launch.locked || launch.mode === "read",
      mode: launch.mode === "live" ? "live" : "read",
      external,
    });
  }, [launch, target]);
  return null;
}
