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
import {
  androidVoiceOverlay as native,
  liveClockNow,
  type InstantRequest,
} from "../io/androidVoiceOverlay";
import {
  assistantModelKey,
  createEmptyAssistantThread,
  matchesAssistantModel,
} from "./createAssistantThread";
import { assistantDestinationsAtom } from "./assistantDestinations";
import { requestAssistantVoice, ExternalLaunch } from "./androidAssistant";
import { useThreadVoiceControls, type ThreadVoiceControlsOptions } from "../useThreadVoiceControls";
import { resolveLiveVoiceTransport } from "../core/voiceCall";
import { hasAndroidPcmVoice } from "../io/androidPcmVoice";

const surfaceFocus = { isFocused: () => true };
export function AssistantSurface() {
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
  const status = project
    ? destinations.statuses.get(EnvironmentId.make(project.environmentId))
    : "loading";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one React root per Android overlay, including later launches.
  useEffect(() => {
    markLaunchSettled();
    const refresh = () => {
      void native?.instantRequest().then((next) => {
        if (next) setRequest((old) => (old?.id === next.id ? old : next));
      });
    };
    const listener = native?.addListener("onInstantAssistant", refresh);
    refresh();
    return () => listener?.remove();
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind native audio once after the server catalog synchronizes.
  useEffect(() => {
    if (!request || !project || started.current === request.id) return;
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
    started.current = id;
    const picked = pickAssistantProjectThread({
      project,
      threads: shells,
      nowMs: Date.now(),
      newThread: assistantStartsFresh(settings.assistantRepeat, request.fresh, request.locked),
      reuseEmpty: request.locked ? () => false : matchesAssistantModel(project),
    });
    const result =
      picked.kind === "existing"
        ? Promise.resolve({
            threadId: picked.thread.id,
            environmentId: picked.thread.environmentId,
          })
        : createEmptyAssistantThread(project);
    void result.then((target) => {
      if (!target) {
        void native?.instantDone(id, true);
        return;
      }
      if (started.current === id) setSelection({ target, launch: request });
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
      connected={status === "ready"}
      allowed={!!destination}
      canRead={destination?.read === true}
      onNew={() => {
        if (!project) return;
        void createEmptyAssistantThread(project).then((target) => {
          if (target) setSelection({ target, launch: { ...selection.launch, mode: "read" } });
        });
      }}
    />
  );
}

function Session({
  thread,
  target,
  launch,
  connected,
  allowed,
  canRead,
  onNew,
}: {
  thread: ThreadVoiceControlsOptions["thread"];
  target: ScopedThreadRef;
  launch: InstantRequest;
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
      ...(launch.locked ? {} : { onStartNewThread: onNew }),
    },
    true,
    surfaceFocus,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hand off one launch to the mounted conversation controller.
  useEffect(() => {
    const external =
      launch.mode === "read"
        ? undefined
        : new ExternalLaunch(
            launch.mode === "live" ? "live" : "record",
            liveClockNow() + 30000,
            () => {},
            launch.id,
          );
    requestAssistantVoice({
      ref: target,
      surface: true,
      wakeWord: launch.wakeWord,
      skipAppAccess: launch.locked || launch.retry === true || launch.mode === "read",
      mode: launch.mode === "live" ? "live" : "read",
      external,
    });
  }, [launch, target]);
  return null;
}
