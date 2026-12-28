import { setAudioModeAsync } from "expo-audio";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { voiceInputBlocksSubmission } from "@t3tools/client-runtime/voice-input";
import { useGT, useMessages } from "gt-react-native";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { messageFromError, resolveMarkedText } from "@t3tools/client-runtime/errors";

import { useUiLanguage } from "../../i18n";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useEnvironmentPresentation } from "../../state/presentation";
import { uuidv4 } from "../../lib/uuid";
import {
  type AssistantMode,
  registerForegroundVoice,
  takeAssistantVoice,
  useAssistantRequest,
  type AssistantRequest,
  type ExternalLaunch,
} from "./assistant/androidAssistant";
import { sameAssistantTarget } from "./assistant/assistantTarget";
import { usePrimaryButton } from "./primary-button/usePrimaryButton";
import { useMessagePlayback } from "./useMessagePlayback";
import { keepScreenAwakeWhileForeground } from "../../lib/keepScreenAwake";
import { readAloudController } from "../read-aloud/playback";
import { rememberReadingEnvironment } from "../read-aloud/readingEnvironment";
import { readAloudEnabled } from "../read-aloud/readAloudThreadControls";
import { useReadAloudThreadSession } from "../read-aloud/useReadAloudThreadSession";
import { useCodexRealtimeVoice } from "../threads/useCodexRealtimeVoice";
import { useGlobalVoiceInput } from "../voice-input/VoiceInputProvider";
import {
  canOpenVoiceOverlay,
  canSelectMode,
  overlayNeedsMicrophone,
  voiceButtons,
  type OverlayFailure,
  type VoiceControlState,
  type VoiceEffect,
  type VoiceEvent,
  type VoiceMode,
  formatLiveDuration,
  resolveVoiceDispatchMode,
  type VoiceDispatchContext,
  type VoiceControlAction,
} from "./core/voiceControls";
import {
  addRecordingEndedListener,
  androidVoiceOverlay,
  liveClockNow,
  microphoneGranted,
  prepareAndroidVoiceOverlay,
  type OverlaySnapshot,
  addRecordingTickListener,
  addSubmitTextListener,
  type OverlaySlot,
} from "./io/androidVoiceOverlay";
import { cancelVoiceInput, captureVoiceInput, saveVoiceInput } from "./io/captureVoiceInput";
import { rememberReadMode, useReadModeRemembered } from "./io/readModeThread";
import { recordingService, requestRecordingNotification } from "./io/recordingService";
import { assistantRecovery, savedRecordings, useSavedRecording } from "./io/savedRecordingStore";
import { transcribeRecording } from "./io/transcribeRecording";
import {
  createVoiceRecording,
  type DeliveryPorts,
  type RecordingFailure,
} from "./io/voiceRecording";
import { clearOverlayPlaybackTarget, setOverlayPlaybackTarget } from "./io/voiceOverlayPlayback";
import { createVoiceOverlayLease } from "./io/voiceOverlayLease";
import { dispatchVoiceEvent, dispatchVoiceCommand } from "./voiceControlDispatcher";
import {
  readVoiceTargetAccess,
  sendVoiceTranscript,
  sendOverlayText,
} from "./io/sendVoiceTranscript";
import { useAtomValue } from "@effect/atom-react";
import { READ_ALOUD_SPEEDS } from "@t3tools/contracts/readAloud";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import type { VoiceTransport } from "@t3tools/contracts/voice";
import type { PhoneAssistantContext } from "@t3tools/contracts/composerContext";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-list";
import { latestRunningWork } from "@t3tools/client-runtime/work-log/presentation";
import { buildThreadFeed, workEntryRowLabel } from "@t3tools/client-runtime/work-log/thread-feed";
import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import * as Atom from "effect/reactivity/Atom";
import * as Dialog from "../../components/ui/Dialog";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { environmentProjects } from "../../state/projects";
import { environmentThreadDetails } from "../../state/threads";
import { useTimelineVisibleTurnItems } from "../../state/use-thread-detail";
import { useAtomCommand } from "../../state/use-atom-command";
import { scheduleAndroidBackgroundDelay } from "../../lib/androidBackgroundDelay";
import { playButtonCue, reserveRecordingFocus } from "./io/androidMediaButtons";
import { alertReadAloudError } from "../read-aloud/ReadAloudButton";
import { useThreadReadAloudSettings } from "../read-aloud/useThreadReadAloudSettings";
import { playbackOptions } from "../read-aloud/voiceCatalogSelection";
import { activeVoiceTransport } from "./core/voiceCall";
import { usePcmRealtimeVoice } from "./usePcmRealtimeVoice";
import { messageInThread, messagePlaybackId } from "./core/messagePlayback";
import {
  resolveVoiceDisplayState,
  resolveVoiceTransportRow,
  TRANSIENT_MIN_DISPLAY_MS,
} from "./core/voiceState";
import type { VoiceDisplayKind, VoiceTransportAction, VoiceTransportSlot } from "./core/voiceState";
import { playSavedRecording } from "./io/playSavedRecording";
import { phoneDisconnected, usePhoneShare } from "./io/sharePhone";

export interface ThreadVoiceControlsOptions extends VoiceDispatchContext {
  readonly surface?: string;
  readonly phoneControl?: boolean;
  readonly phoneAssistant?: boolean;
  readonly thread: EnvironmentThreadShell;
  readonly threadRef: ScopedThreadRef;
  readonly feed?: ReadonlyArray<ThreadFeedEntry>;
  readonly canOperate: boolean;
  readonly canRead: boolean;
  readonly liveTransport: VoiceTransport | undefined;
  readonly connected: boolean;
  readonly blocked: boolean;
  readonly liveBlocked: boolean;
  readonly pendingRequest: boolean;
  readonly pendingRequestLabel?: string;
  readonly activeWorkStartedAt?: string | null;
  readonly windowsDrivePaths?: boolean;
  readonly onStartNewThread?: () => void;
  readonly onModeChange: (mode: VoiceMode) => void;
  readonly dismissKeyboard: () => void;
}

const EMPTY_STREAMING_REPLY_ATOM = Atom.make<string | null>(null);

function extractFeedVoiceContext(
  feed: ReadonlyArray<ThreadFeedEntry> | undefined,
  timelineItems: OrchestrationV2ThreadProjection["visibleTurnItems"] | undefined,
) {
  let latestUserPrompt: string | undefined;
  let latestAssistantMessage: { readonly id: string; readonly text: string } | undefined;
  let latestStreamingAssistantItemId:
    | OrchestrationV2ThreadProjection["visibleTurnItems"][number]["item"]["id"]
    | undefined;
  if (feed) {
    for (let i = feed.length - 1; i >= 0; i--) {
      const entry = feed[i];
      if (!entry || entry.type !== "message") continue;
      const text = entry.message.text.trim();
      if (!text) continue;
      if (!latestUserPrompt && entry.message.role === "user") {
        latestUserPrompt = text;
      } else if (!latestAssistantMessage && entry.message.role === "assistant") {
        latestAssistantMessage = { id: entry.message.id, text: entry.message.text };
      }
      if (latestUserPrompt && latestAssistantMessage) break;
    }
    return { latestUserPrompt, latestAssistantMessage, latestStreamingAssistantItemId };
  }
  if (!timelineItems) {
    return { latestUserPrompt, latestAssistantMessage, latestStreamingAssistantItemId };
  }
  for (let i = timelineItems.length - 1; i >= 0; i--) {
    const item = timelineItems[i]?.item;
    if (!item) continue;
    if (!latestUserPrompt && item.type === "user_message") {
      const text = item.text.trim();
      if (text) latestUserPrompt = text;
    } else if (!latestAssistantMessage && item.type === "assistant_message") {
      if (item.status === "running") {
        latestStreamingAssistantItemId ??= item.id;
      }
      const text = item.text.trim();
      if (text) {
        latestAssistantMessage = { id: item.messageId, text: item.text };
      }
    }
    if (latestUserPrompt && latestAssistantMessage) break;
  }
  return { latestUserPrompt, latestAssistantMessage, latestStreamingAssistantItemId };
}

function runningToolLabel(
  feed: ReadonlyArray<ThreadFeedEntry> | undefined,
  timeline: OrchestrationV2ThreadProjection["visibleTurnItems"] | undefined,
  runId: string | undefined,
  resolve: ReturnType<typeof useMessages>,
) {
  // The timeline is ungrouped. Only materialize the running tool, never the whole history.
  if (!feed) {
    const row = timeline?.findLast(
      ({ item }) =>
        item.status === "running" &&
        (!runId || item.runId === runId) &&
        (item.type === "command_execution" ||
          item.type === "file_change" ||
          item.type === "file_search" ||
          item.type === "web_search" ||
          item.type === "dynamic_tool" ||
          item.type === "approval_request"),
    );
    if (!row) return;
    feed = buildThreadFeed([row], { resolve });
  }
  for (let i = feed.length - 1; i >= 0; i--) {
    const entry = feed[i];
    if (entry?.type !== "activity-group" || (runId && entry.runId !== runId)) continue;
    const activity = latestRunningWork(entry.activities, (item) =>
      item.toolLike &&
      item.projectedItem.item.type !== "reasoning" &&
      item.projectedItem.item.status === "running"
        ? item.workEntry
        : null,
    );
    if (activity) return workEntryRowLabel(activity.workEntry, false, resolve);
  }
}

function isoToElapsedRealtimeMs(iso: string | null | undefined): number | undefined {
  if (!iso) return undefined;
  const wallMs = Date.parse(iso);
  if (!Number.isFinite(wallMs)) return undefined;
  const elapsed = Math.max(0, Date.now() - wallMs);
  return Math.max(0, liveClockNow() - elapsed);
}

export function useThreadVoiceControls(
  options: ThreadVoiceControlsOptions,
  focused: boolean,
  navigation: { isFocused(): boolean },
) {
  const { threadRef } = options;
  const gt = useGT();
  const formattingLocale = useFormattingLocale();
  const { themeAppearance, themeMode } = useAppearancePreferences();
  const { direction } = useUiLanguage();
  const { presentation } = useEnvironmentPresentation(threadRef.environmentId);
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const projectTitle = projects.find(
    (project) =>
      project.environmentId === threadRef.environmentId && project.id === options.thread.projectId,
  )?.title;
  const displayTitle =
    options.thread.title === "New thread" ? gt`New thread` : options.thread.title;
  const {
    controls,
    snapshot: read,
    denied,
  } = useReadAloudThreadSession(threadRef, displayTitle, projectTitle, focused, navigation);
  const automatic = read !== null && readAloudEnabled(read.state);
  const readAloudVoice = useThreadReadAloudSettings(threadRef.environmentId, threadRef.threadId);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const assistantRequest = useAssistantRequest();
  const [assistantGoal, setAssistantGoal] = useState<AssistantMode | null>(null);
  const overlaySession = useRef<string | undefined>(undefined);
  const microphoneOverlay = useRef(false);
  const externalStart = useRef<ExternalLaunch | null>(null);
  const assistantLiveStarted = useRef(false);
  const [recordingStartedAtMs, setRecordingStartedAtMs] = useState<number>();
  const [sentAtMs, setSentAtMs] = useState<number>();
  const [lastSentTranscript, setLastSentTranscript] = useState<string>();
  const [heldDelivery, setHeldDelivery] = useState<"transcribing" | "sending" | null>(null);
  const heldDeliveryUntilRef = useRef(0);
  const cancelHeldDeliveryDelay = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- open speech settings on the most recently focused conversation's server
  useEffect(() => {
    if (focused) rememberReadingEnvironment(threadRef.environmentId);
  }, [focused, threadRef.environmentId]);
  const remembered = useReadModeRemembered(threadRef);
  const [chosenMode, setChosenMode] = useState<VoiceMode>();
  const [floating, setFloating] = useState(false);
  if (!focused && chosenMode === "read" && !automatic && !remembered) setChosenMode(undefined);
  const mode = chosenMode ?? (automatic || remembered ? "read" : "write");
  const showMode = useEffectEvent(options.onModeChange);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the screen lays out its composer around the mode, including one restored from storage
  useLayoutEffect(() => {
    showMode(mode);
    return () => showMode("write");
  }, [mode]);
  const [overlayInputMode, setOverlayInputMode] = useState<"write" | "voice">("write");
  const [overlayPending, setOverlayPending] = useState(false);
  const [overlayError, setOverlayError] = useState<OverlayFailure | null>(null);
  const [delivery, setDelivery] = useState<"opening" | "transcribing" | "sending" | null>(null);
  const [sendingText, setSendingText] = useState(false);
  const [failure, setFailure] = useState<RecordingFailure | null>(null);
  const phoneShare = usePhoneShare(threadRef);
  const [lockedRecording, setLockedRecording] = useState(true);
  const savedRecording = useSavedRecording(threadRef);
  const [savedPlaying, setSavedPlaying] = useState(false);
  const [savedPlaybackProgress, setSavedPlaybackProgress] = useState(1);
  const stopSavedPlayerRef = useRef<(() => void) | null>(null);
  const resolveMessage = useMessages();
  const [liveStartedAtMs, setLiveStartedAtMs] = useState<number>();
  const [overlay] = useState(() =>
    createVoiceOverlayLease({
      prepare: options.surface ? async () => "ready" as const : prepareAndroidVoiceOverlay,
      start: (snapshot) =>
        options.surface
          ? Promise.resolve(true)
          : (androidVoiceOverlay?.start(snapshot) ?? Promise.resolve(false)),
      stop: (sessionId, cancelReturn) =>
        (sessionId && androidVoiceOverlay?.stop(sessionId, cancelReturn)) || Promise.resolve(),
    }),
  );
  const assistantOrigin = useRef<PhoneAssistantContext | undefined>(undefined);
  const disposed = useRef(false);
  const [recording] = useState(createVoiceRecording);
  const timelineItems = useTimelineVisibleTurnItems(options.feed === undefined ? threadRef : null);
  const latestTimelineItems = useRef(timelineItems);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep latest timeline items accessible to replay handler
  useLayoutEffect(() => {
    latestTimelineItems.current = timelineItems;
  }, [timelineItems]);
  const latestRoute = useRef(options);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- async audio callbacks validate the current route at each I/O boundary
  useLayoutEffect(() => {
    latestRoute.current = options;
  }, [options]);
  const canBackground = useCallback(() => overlay.active() && microphoneOverlay.current, [overlay]);
  const onLiveConnected = () => {
    const now = liveClockNow();
    setLiveStartedAtMs((startedAtMs) => startedAtMs ?? now);
  };
  const codexLive = useCodexRealtimeVoice(
    threadRef.environmentId,
    threadRef.threadId,
    canBackground,
    onLiveConnected,
  );
  const pcmLive = usePcmRealtimeVoice(
    threadRef.environmentId,
    threadRef.threadId,
    canBackground,
    onLiveConnected,
  );
  const isPcmLive =
    activeVoiceTransport(options.liveTransport, pcmLive.phase, codexLive.phase) === "pcm";
  const live = isPcmLive ? pcmLive : codexLive;
  const dictation = useGlobalVoiceInput();
  const { session } = dictation;
  const owner = JSON.stringify(["voice-controls", threadRef.environmentId, threadRef.threadId]);
  const [nativeCapture, setNativeCapture] = useState(false);
  const nativeTake = useRef<{ id: string; discard: boolean } | null>(null);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const buttonQuiet =
    preferences._tag === "Success" && preferences.value.assistantButtonSilence
      ? (preferences.value.assistantQuiet ?? 2000)
      : 0;
  const recordingPhase = nativeCapture
    ? "recording"
    : dictation.ownerKey === owner
      ? dictation.state.phase
      : "idle";
  const recordingBusy = nativeCapture || (dictation.ownerKey === owner && dictation.isBusy);
  const liveBusy = live.phase !== "idle" && live.phase !== "error";
  const voiceBusy = nativeCapture || dictation.isBusy || delivery !== null || liveBusy;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ignore external launches before Android brings an active call or recording to the foreground
  useEffect(() => {
    if (!focused) return;
    androidVoiceOverlay?.assistantBusy?.(voiceBusy);
    return () => androidVoiceOverlay?.assistantBusy?.(false);
  }, [focused, voiceBusy]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retain an incoming sentence without interrupting the current call or recording.
  useEffect(() => {
    const native = androidVoiceOverlay;
    if (!native || !focused || (!options.surface && !voiceBusy)) return;
    const retain = () =>
      void native.instantFiles().then((files) => {
        for (const file of files) assistantRecovery?.retain(file, threadRef);
      });
    const listener = native.addListener("onInstantAssistant", retain);
    retain();
    return () => listener.remove();
  }, [focused, voiceBusy, options.surface, threadRef]);
  const permitted = focused && options.canOperate && options.connected;
  const keepScreenOnForReadMode = focused && mode === "read";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read mode stays awake while waiting for the next reply.
  useEffect(
    () => (keepScreenOnForReadMode ? keepScreenAwakeWhileForeground() : undefined),
    [keepScreenOnForReadMode],
  );
  const message = useMessagePlayback(threadRef);
  const messageReading = message !== undefined;
  const readReady = read?.state.controller.kind === "active";
  const activeVoice = liveBusy || messageReading || automatic || recordingBusy;
  const playback = message?.playback ?? read?.state.playback;
  const voiceState: VoiceControlState = {
    mode,
    liveBusy,
    recordingBusy: recordingBusy || delivery !== null,
    canRead: permitted && options.canRead && read !== null,
    canLive: permitted && options.liveTransport !== undefined,
    permitted,
    blocked: options.blocked,
    liveBlocked: options.liveBlocked,
    audioInputBusy: dictation.isBusy,
    canStartLive: options.liveTransport !== undefined && live.canStart,
    liveConnected: live.phase === "connected",
    liveStopping: live.phase === "stopping",
    muted: live.muted,
    recording: recordingPhase === "recording",
    recordingPreparing: delivery === "opening",
    recordingSending: delivery === "transcribing" || delivery === "sending",
    canRecord: Boolean((mode === "write" || readReady || messageReading) && dictation.isAvailable),
    messageReading,
    readEnabled: automatic,
    playback: playback ?? undefined,
    floating,
    overlayOpening: overlayPending,
  };

  const stopSavedPlayback = useCallback(() => {
    stopSavedPlayerRef.current?.();
    stopSavedPlayerRef.current = null;
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release the saved-recording native player when leaving or when the recording is removed
  useEffect(() => {
    if (!savedRecording) stopSavedPlayback();
    return () => stopSavedPlayback();
  }, [savedRecording, stopSavedPlayback]);

  const toggleSavedPlayback = () => {
    if (savedPlaying) {
      stopSavedPlayback();
      return;
    }
    if (!savedRecording) return;
    setSavedPlaying(true);
    setSavedPlaybackProgress(0);
    void (controls.getSnapshot()?.suspendForRecording() ?? Promise.resolve(false)).then(() => {
      if (disposed.current) return;
      const ended = () => {
        stopSavedPlayerRef.current = null;
        void controls.getSnapshot()?.resumeAfterRecording();
        if (!disposed.current) {
          setSavedPlaying(false);
          setSavedPlaybackProgress(1);
        }
      };
      stopSavedPlayerRef.current = playSavedRecording(savedRecording.uri, ended, (progress) => {
        if (!disposed.current) setSavedPlaybackProgress(progress);
      });
    });
  };

  const deliveryPorts = (): DeliveryPorts => {
    const currentRead = controls.getSnapshot();
    return {
      access() {
        const current = latestRoute.current;
        const access = readVoiceTargetAccess(current.threadRef);
        return {
          target: current.threadRef,
          connected: access.connected && current.connected && access.connection !== null,
          focused: !disposed.current && navigation.isFocused(),
          authorized: current.canOperate && access.authorized,
          blocked: current.blocked,
        };
      },
      resume: () => currentRead?.resumeAfterRecording() ?? Promise.resolve(),
      async transcribe(id, signal) {
        const recording = savedRecordings.get(id);
        if (!recording) return "";
        if (recording.transcript) {
          if (!disposed.current) setLastSentTranscript(recording.transcript);
          return recording.transcript;
        }
        const transcript = await transcribeRecording(recording.uri, signal);
        if (transcript) {
          savedRecordings.setTranscript(id, transcript);
          if (!disposed.current) setLastSentTranscript(transcript);
        }
        return transcript;
      },
      async send(id, text, signal) {
        const recording = savedRecordings.get(id);
        if (!recording) return false;
        if (!disposed.current) {
          setLastSentTranscript(text);
          setSentAtMs(liveClockNow());
        }
        const current = latestRoute.current;
        const outcome = await sendVoiceTranscript(
          current.thread,
          recording,
          text,
          signal,
          mode === "read",
          resolveVoiceDispatchMode(current),
        );
        if (outcome === "refused") savedRecordings.renewCommand(id);
        return outcome === "sent";
      },
      sent: savedRecordings.remove,
      progress(phase) {
        if (phase === "opening") session.setOwnerFocused(owner, true);
        if (disposed.current) return;
        cancelHeldDeliveryDelay.current?.();
        cancelHeldDeliveryDelay.current = null;
        setDelivery(phase);
        if (phase === "transcribing" || phase === "sending") {
          setHeldDelivery(phase);
          heldDeliveryUntilRef.current = Date.now() + TRANSIENT_MIN_DISPLAY_MS;
        } else {
          setHeldDelivery(null);
        }
        setFailure(null);
      },
      failed(reason) {
        cancelHeldDeliveryDelay.current?.();
        cancelHeldDeliveryDelay.current = null;
        if (!disposed.current) {
          setHeldDelivery(null);
          setFailure(reason);
        }
      },
      finished() {
        session.setOwnerFocused(owner, false);
        if (disposed.current) return;
        setDelivery(null);
        setRecordingStartedAtMs(undefined);
        const remaining = heldDeliveryUntilRef.current - Date.now();
        if (remaining <= 0) {
          setHeldDelivery(null);
          return;
        }
        const releaseHold = () => {
          cancelHeldDeliveryDelay.current = null;
          if (!disposed.current) setHeldDelivery(null);
        };
        const cancel = scheduleAndroidBackgroundDelay(releaseHold, remaining, releaseHold);
        if (cancel) {
          cancelHeldDeliveryDelay.current = cancel;
        } else if (Platform.OS !== "android" || AppState.currentState === "active") {
          const timer = setTimeout(releaseHold, remaining);
          cancelHeldDeliveryDelay.current = () => clearTimeout(timer);
        } else {
          releaseHold();
        }
      },
    };
  };
  const captureRecording = (signal: AbortSignal, external?: ExternalLaunch) =>
    captureVoiceInput({
      session,
      recordings: savedRecordings,
      assistant:
        external || options.surface || overlay.active() ? assistantOrigin.current : undefined,
      owner,
      target: threadRef,
      signal,
      allowBackground: () => canBackground() || recordingService.held(),
      onRecordingCreated(id) {
        void androidVoiceOverlay
          ?.bindAssistantScreen?.(threadRef.environmentId, threadRef.threadId, id)
          .catch(() => undefined);
      },
      onStarted() {
        if (external) {
          if (!external.valid() || !latestRoute.current.connected || !navigation.isFocused()) {
            external.finish(false);
            return;
          }
          externalStart.current = null;
          external.finish(true);
          setAssistantGoal(null);
          playButtonCue("on");
          if (!options.surface) void androidVoiceOverlay?.returnToPreviousApp?.();
        }
        setDelivery(null);
        setRecordingStartedAtMs(liveClockNow());
        if (canBackground()) return;
        void recordingService
          .start({
            title: gt`Recording`,
            text: options.thread.title,
            stop: gt`Stop and save`,
          })
          .then((started) => {
            if (!disposed.current && !signal.aborted) setLockedRecording(started);
          });
      },
    }).finally(recordingService.stop);
  const startRecording = (handsFree = false, external?: ExternalLaunch) => {
    const currentRead = controls.getSnapshot();
    if (
      (!currentRead && mode !== "write") ||
      voiceInputBlocksSubmission(session.getSnapshot().state)
    )
      return;
    const origin =
      external || options.surface || overlay.active() ? assistantOrigin.current : undefined;
    const surfaceId = external?.surfaceId;
    const useNative = !!surfaceId || (!external && buttonQuiet > 0 && !!androidVoiceOverlay);
    setLockedRecording(true);
    void recording
      .start({
        ...deliveryPorts(),
        reserveFocus: () => (useNative ? () => {} : reserveRecordingFocus(handsFree)),
        playbackRequested: Boolean(
          message ||
          savedPlaying ||
          (currentRead?.state.playback?.requested &&
            currentRead.state.playback.index !== undefined),
        ),
        stopCurrent: () => {
          stopSavedPlayback();
          if (message) message.invoke("stopCurrent");
          else currentRead?.invoke("stopCurrent");
        },
        async suspend() {
          if (!options.surface) await requestRecordingNotification();
          if (message || !currentRead || !automatic) return true;
          return currentRead.suspendForRecording();
        },
        capture: async (signal) => {
          if (useNative && androidVoiceOverlay) {
            const standalone = !surfaceId && !canBackground();
            if (standalone) {
              if (
                !(await microphoneGranted()) ||
                !(await recordingService.start({
                  title: gt`Recording`,
                  text: options.thread.title,
                  stop: gt`Stop and save`,
                }))
              )
                return signal.aborted ? null : captureRecording(signal, external);
              if (signal.aborted) {
                recordingService.stop();
                return null;
              }
            }
            if (surfaceId) {
              if (
                !external?.valid() ||
                !external.recordingId ||
                !latestRoute.current.connected ||
                !navigation.isFocused()
              )
                return null;
              externalStart.current = null;
              external.finish(true);
              setAssistantGoal(null);
              return { id: external.recordingId, interrupted: false };
            }
            const take = { id: uuidv4(), discard: false };
            nativeTake.current = take;
            holdNative.current = false;
            setNativeCapture(true);
            setDelivery(null);
            setRecordingStartedAtMs(liveClockNow());
            const abort = () => void androidVoiceOverlay?.stopInstantAudio(take.id, take.discard);
            signal.addEventListener("abort", abort, { once: true });
            const file = await androidVoiceOverlay
              .buttonAudio(
                take.id,
                buttonQuiet,
                threadRef.environmentId,
                threadRef.threadId,
                origin ? (origin.wakeWord ?? "") : null,
              )
              .catch(() => null)
              .finally(() => {
                signal.removeEventListener("abort", abort);
                nativeTake.current = null;
                if (standalone) recordingService.stop();
                setNativeCapture(false);
              });
            if (!file) {
              void assistantRecovery?.threads();
              return null;
            }
            if (!assistantRecovery?.retain(file, file.target ?? null)) return null;
            if (take.discard) {
              savedRecordings.remove(file.id);
              return null;
            }
            return {
              id: file.id,
              interrupted: signal.aborted || holdNative.current || disposed.current,
            };
          }
          return external &&
            (!external.valid() || !latestRoute.current.connected || !navigation.isFocused())
            ? Promise.resolve(null)
            : captureRecording(signal, external);
        },
      })
      .finally(() => external?.finish(false));
  };
  const canSendFollowUp =
    permitted && !options.blocked && !dictation.isBusy && delivery === null && !sendingText;
  const sendSavedRecording = () => {
    if (!canSendFollowUp) return;
    stopSavedPlayback();
    if (savedRecording) void recording.deliver(deliveryPorts(), savedRecording.id);
  };
  const removeSavedRecording = () => {
    stopSavedPlayback();
    setFailure(null);
    if (savedRecording) savedRecordings.remove(savedRecording.id);
  };
  const holdNative = useRef(false);
  const saveRecording = () => {
    const phase = recording.phase();
    if (nativeTake.current) {
      holdNative.current = true;
      void androidVoiceOverlay?.stopInstantAudio(nativeTake.current.id, false);
    } else if (phase === "capturing") void saveVoiceInput(session, owner);
    else if (phase === "delivering") recording.cancel();
  };
  const changeMode = (next: VoiceMode, keepAssistant = false) => {
    if (!keepAssistant && next === "write" && mode !== "write") phoneShare.stop();
    if (!disposed.current) setChosenMode(next);
    rememberReadMode(threadRef, next === "read");
  };
  const stopOverlay = (preserveShare = false) => {
    assistantOrigin.current = undefined;
    if (!options.surface || !disposed.current) overlay.stop(!disposed.current);
    if (preserveShare) phoneShare.stopScreen();
    else phoneShare.stop();
    clearOverlayPlaybackTarget(threadRef);
    overlaySession.current = undefined;
    microphoneOverlay.current = false;
    if (!disposed.current) {
      setAssistantGoal(null);
      setFloating(false);
      setOverlayPending(false);
      setOverlayError(null);
    }
  };
  const routePlayback = (action: "previous" | "next" | "pause" | "play" | "stopCurrent") => {
    if (message) message.invoke(action);
    else controls.getSnapshot()?.invoke(action);
  };
  const replayLastAssistant = () => {
    const latest = extractFeedVoiceContext(
      latestRoute.current.feed,
      latestTimelineItems.current,
    ).latestAssistantMessage;
    if (!latest) return;
    const id = messagePlaybackId(threadRef, latest.id);
    if (overlay.active()) {
      void setAudioModeAsync({ shouldPlayInBackground: true }).catch(() => undefined);
    }
    readAloudVoice.withVoice((voice) => {
      // Acquiring playback without suspending the automatic reader cancels its session.
      const reader =
        Platform.OS === "android" && readReady && !messageReading ? controls.getSnapshot() : null;
      const held = reader?.suspendForRecording();
      void readAloudController
        .toggle(id, latest.text, voice, {
          windowsDrivePaths: latestRoute.current.windowsDrivePaths,
        })
        .then(() => alertReadAloudError(id, gt`Could not read aloud`))
        .finally(async () => {
          if (
            (await held) &&
            !messageInThread(threadRef, readAloudController.getSnapshot()) &&
            !voiceInputBlocksSubmission(session.getSnapshot().state)
          ) {
            await reader?.resumeAfterRecording();
          }
        });
    });
  };
  const cycleSpeed = () => {
    const speeds = READ_ALOUD_SPEEDS;
    const currentIndex = speeds.findIndex((speed) => speed === readAloudVoice.settings.speed);
    const nextSpeed = speeds[(currentIndex + 1) % speeds.length] ?? speeds[0]!;
    if (nextSpeed === readAloudVoice.settings.speed) return;
    // fork(voice-catalog) speed changes do not create an explicit provider preference
    void savePreferences(
      Platform.OS === "android"
        ? { readAloudPlayback: playbackOptions({ ...readAloudVoice.settings, speed: nextSpeed }) }
        : { readAloud: { ...readAloudVoice.settings, speed: nextSpeed } },
    );
    void readAloudController.setSpeed(nextSpeed);
  };
  const manualHandoff = useRef(false);
  const adapters: Record<VoiceEffect, () => void> = {
    dismissKeyboard: options.dismissKeyboard,
    stopManualPlayback: () => readAloudController.stop(),
    enableReading: () => {
      if (messageReading) manualHandoff.current = true;
      controls.getSnapshot()?.invoke(messageReading ? "holdForManual" : "toggle");
    },
    resumeReading: () => void controls.getSnapshot()?.resumeAfterRecording(),
    disableReading: () => controls.getSnapshot()?.invoke("disable"),
    write: () => changeMode("write"),
    read: () => changeMode("read"),
    live: () => changeMode("live"),
    startLive() {
      if (voiceInputBlocksSubmission(session.getSnapshot().state)) return;
      setLiveStartedAtMs(undefined);
      void live.start();
    },
    stopLive: () => void live.stop(),
    toggleMute: live.toggleMute,
    startRecording,
    finishRecording: () =>
      nativeTake.current
        ? void androidVoiceOverlay?.stopInstantAudio(nativeTake.current.id, false)
        : void session.controller.stop(),
    saveRecording,
    cancelAndResumeRecording: () => {
      if (nativeTake.current) nativeTake.current.discard = true;
      const currentRead = controls.getSnapshot();
      recording.cancel();
      void cancelVoiceInput(session, owner).then(() => currentRead?.resumeAfterRecording());
    },
    previous: () => routePlayback("previous"),
    next: () => routePlayback("next"),
    pause: () => routePlayback("pause"),
    play: () => routePlayback("play"),
    stopCurrent: () => routePlayback("stopCurrent"),
    stopOverlay,
  };
  const dispatch = (event: VoiceEvent) =>
    dispatchVoiceEvent(
      { ...voiceState, floating: overlay.active(), overlayOpening: overlay.opening() },
      event,
      phoneShare.assistant &&
        !denied &&
        (event.type === "leave" ||
          (event.type === "background" && !overlay.active() && !overlay.opening()))
        ? {
            ...adapters,
            stopOverlay: () => stopOverlay(true),
            write: () => changeMode("write", true),
          }
        : adapters,
    );
  const handleVoiceCommand = useEffectEvent(() => {
    if (!navigation.isFocused() || disposed.current) return false;
    return dispatchVoiceCommand(voiceState, {
      ...adapters,
      startRecording: () => startRecording(true),
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register the currently focused native voice owner for system assistant launches
  useEffect(() => {
    if (focused && activeVoice)
      return registerForegroundVoice(threadRef, () => handleVoiceCommand());
  }, [focused, activeVoice, threadRef]);
  const primaryButton = usePrimaryButton({ state: voiceState, canBackground, dispatch });
  const end = () => dispatch({ type: "end" });
  const endCurrent = useEffectEvent(end);
  const leaveCurrent = useEffectEvent(() => dispatch({ type: "leave" }));
  const goOffline = useEffectEvent(() => {
    externalStart.current?.finish(false);
    phoneDisconnected(threadRef);
    dispatch({ type: "offline" });
  });
  const resumeReadMode = useEffectEvent(() => {
    if (!automatic || !messageReading) dispatch({ type: "resume" });
  });
  const closeOnBackground = useEffectEvent(() => {
    if (overlay.active()) void androidVoiceOverlay?.setOverlayVisible?.(true);
    dispatch({ type: "background" });
  });
  const keepOnBlur = automatic || messageReading || floating;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the global reader and floating overlay can outlive route focus
  useEffect(() => {
    if (denied || (!focused && !keepOnBlur)) leaveCurrent();
    else if (focused && !permitted) goOffline();
  }, [focused, denied, permitted, keepOnBlur]);
  const canResumeReadMode = mode === "read" && voiceState.canRead;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the native reader restarts once the thread, its settings and its connection are all available again
  useEffect(() => {
    if (canResumeReadMode) resumeReadMode();
  }, [canResumeReadMode]);
  const interruptRecording = useEffectEvent(saveRecording);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the notification and phone calls end a recording from outside the app
  useEffect(() => {
    const listener = addRecordingEndedListener(() => interruptRecording());
    return () => listener?.remove();
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep observing replies while the legacy one-shot player owns audio
  useLayoutEffect(() => {
    if (mode !== "read" || !permitted) {
      manualHandoff.current = false;
      return;
    }
    const current = controls.getSnapshot();
    if (!current) return;
    if (messageReading) {
      manualHandoff.current = true;
    } else if (manualHandoff.current && readReady && delivery === null && !recordingBusy) {
      manualHandoff.current = false;
      void current.resumeAfterRecording();
    }
  }, [controls, mode, permitted, messageReading, readReady, delivery, recordingBusy]);

  // Unified display state & minimum 600ms hold on transcribing/sending
  const threadStatus = resolveThreadListStatus(options.thread);
  const readFailure =
    read?.state.failure && read.state.failure !== "recording" ? read.state.failure : null;
  const activeLiveCaption = live.captions.findLast((entry) => !entry.final)?.text;
  const liveSpeaking =
    live.phase === "connected" && !live.muted && Boolean(activeLiveCaption?.trim());
  const canRecordNow = Boolean(
    permitted &&
    voiceState.canRecord &&
    !options.blocked &&
    !voiceState.recordingBusy &&
    !dictation.isBusy,
  );
  const effectiveDelivery = sendingText
    ? "sending"
    : (delivery ??
      (recordingPhase === "idle" && !failure && !savedRecording ? heldDelivery : null));
  const display = resolveVoiceDisplayState({
    mode,
    connected: options.connected,
    pendingRequest: options.pendingRequest,
    threadStatus,
    recordingPhase,
    delivery: effectiveDelivery,
    hasSavedRecording: Boolean(savedRecording),
    hasSendFailure: Boolean(failure),
    hasReadFailure: readFailure !== null,
    readEnabled: automatic,
    readReady,
    messageReading,
    playback: playback ?? undefined,
    canRecord: canRecordNow,
    dictationAvailable: dictation.isAvailable,
    livePhase: live.phase,
    liveMuted: live.muted,
    liveSpeaking,
  });

  const { latestUserPrompt, latestAssistantMessage, latestStreamingAssistantItemId } =
    extractFeedVoiceContext(options.feed, timelineItems);
  const liveStreamingReply = useAtomValue(
    floating &&
      overlayInputMode === "write" &&
      mode !== "live" &&
      latestStreamingAssistantItemId !== undefined
      ? environmentThreadDetails.assistantMessageTextAtom(threadRef, latestStreamingAssistantItemId)
      : EMPTY_STREAMING_REPLY_ATOM,
  );
  const replyPreviewText = liveStreamingReply?.trim()
    ? liveStreamingReply
    : latestAssistantMessage?.text;
  const canReplay = Boolean(latestAssistantMessage && readAloudVoice.settings.provider !== "off");
  const canStartLiveNow =
    mode === "live" &&
    voiceButtons(voiceState).some((control) => control.action === "liveStart" && control.enabled);
  const transport = resolveVoiceTransportRow({
    display,
    playback: playback ?? undefined,
    canReplay,
    savedPlaying,
    canStartLive: canStartLiveNow,
    liveConnected: live.phase === "connected",
    liveStopping: live.phase === "stopping",
    liveMuted: live.muted,
  });

  // Push live audio levels to the floating overlay only while recording
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stream microphone metering to the native floating waveform only while recording
  useEffect(() => {
    if (
      nativeCapture ||
      !floating ||
      recordingPhase !== "recording" ||
      !androidVoiceOverlay?.updateAudioLevels
    ) {
      return;
    }
    void androidVoiceOverlay.updateAudioLevels([]);
    const publish = () =>
      void androidVoiceOverlay?.updateAudioLevels?.(dictation.audioLevels.value);
    const ticks = addRecordingTickListener((sessionId) => {
      if (sessionId !== overlaySession.current) return;
      session.sampleNow();
      publish();
    });
    if (ticks) return () => ticks.remove();
    const timer = setInterval(publish, 100);
    return () => clearInterval(timer);
  }, [nativeCapture, floating, recordingPhase, dictation.audioLevels, session]);

  const failureText = () => {
    if (!failure) return undefined;
    switch (failure.kind) {
      case "held":
        return {
          offline: gt`Not connected. Send it when the connection returns.`,
          blocked: gt`The conversation is busy. Send it when the conversation is free.`,
          access: gt`This connection cannot send it.`,
        }[failure.reason];
      case "transcription": {
        const i18nMessage =
          failure.error instanceof Error ? messageFromError(failure.error).i18nMessage : undefined;
        return i18nMessage === undefined
          ? gt`Could not transcribe this recording.`
          : resolveMarkedText(i18nMessage, resolveMessage);
      }
      case "no-speech":
        return gt`No speech was detected.`;
      case "send":
        return gt`Voice message could not be sent`;
    }
  };

  const readFailureText = () => {
    if (!readFailure) return undefined;
    switch (readFailure) {
      case "rate-limited":
        return gt`Speech quota limit reached`;
      case "rejected-key":
      case "authorization":
        return gt`Speech provider key was rejected`;
      case "configuration":
        return gt`Check speech provider settings`;
      case "timeout":
        return gt`Speech request timed out`;
      case "audio":
        return gt`Could not play audio`;
      default:
        return undefined;
    }
  };

  const liveFailureText = () =>
    ({
      microphone: gt`Microphone unavailable`,
      signaling: gt`Voice setup failed`,
      connection: gt`Audio connection failed`,
      provider: isPcmLive ? gt`Voice connection closed` : gt`Codex voice connection closed`,
      unavailable: gt`Voice is unavailable for this thread`,
      "not-idle": isPcmLive
        ? gt`Wait for the agent to finish before starting voice`
        : gt`Wait for Codex to finish before starting voice`,
      "not-loaded": isPcmLive
        ? gt`Could not load this thread. Try starting voice again.`
        : gt`Codex could not load this thread. Try starting voice again.`,
      "already-started": gt`A voice call is already open for this thread`,
      "runtime-policy": isPcmLive
        ? gt`Live is unavailable in Supervised or Plan mode`
        : gt`Codex Live requires Approval required mode in this experiment`,
    })[live.failure ?? "signaling"];

  const statusWords: Record<VoiceDisplayKind, string> = {
    openingThread: gt`Opening conversation`,
    ready: gt`Ready`,
    openingMic: gt`One moment`,
    recording: gt`Recording`,
    saved: gt`Recording saved`,
    transcribing: gt`Transcribing`,
    sending: gt`Sending`,
    thinking: gt`Thinking`,
    preparingSpeech: gt`Preparing speech`,
    reading: gt`Reading aloud`,
    paused: gt`Paused`,
    needsYou: gt`Waiting for you`,
    sendFailed: gt`Not sent`,
    readFailed: gt`Could not read aloud`,
    agentFailed: gt`Stopped`,
    offline: gt`Offline`,
    liveReady: gt`Live voice`,
    liveConnecting: gt`Connecting`,
    liveListening: gt`Listening`,
    liveSpeaking: gt`Speaking`,
    liveMuted: gt`Muted`,
    liveFailed: gt`Could not connect`,
  };
  const statusWord = statusWords[display.kind];

  const toolLabel =
    display.kind === "thinking"
      ? runningToolLabel(
          options.feed,
          timelineItems,
          options.thread.latestRun?.runId,
          resolveMessage,
        )
      : undefined;
  const quotedPrompt = (text: string | undefined) => (text?.trim() ? `"${text.trim()}"` : "");
  const displayCaption = (() => {
    switch (display.kind) {
      case "openingThread":
        return projectTitle ?? options.thread.title;
      case "ready":
        return floating && overlayInputMode === "write" && mode !== "live"
          ? gt`Write a message`
          : gt`Tap red and speak`;
      case "openingMic":
        return gt`Opening microphone`;
      case "recording":
        return lockedRecording ? gt`Tap again to send` : gt`Stops and saves if you leave the app`;
      case "saved":
        return gt`Not sent yet`;
      case "transcribing":
        return gt`Saved until sent`;
      case "sending":
        return quotedPrompt(savedRecording?.transcript ?? lastSentTranscript) || gt`Sending…`;
      case "thinking":
        return (
          toolLabel ||
          quotedPrompt(latestUserPrompt ?? lastSentTranscript) ||
          gt`Working on your request`
        );
      case "preparingSpeech":
        return playback?.currentText ?? latestAssistantMessage?.text ?? gt`Preparing speech`;
      case "reading":
      case "paused":
        return playback?.currentText ?? "";
      case "needsYou":
        return options.pendingRequestLabel ?? gt`The agent needs your response`;
      case "sendFailed":
        return failureText() ?? gt`Voice message could not be sent`;
      case "readFailed":
        return readFailureText() ?? "";
      case "agentFailed":
        return gt`The agent stopped with an error`;
      case "offline":
        return gt`Reconnecting…`;
      case "liveReady":
        return isPcmLive ? gt`Start voice` : gt`Codex listens and replies by voice`;
      case "liveConnecting":
        return isPcmLive ? gt`Starting voice` : gt`Live call with Codex`;
      case "liveListening":
        return gt`You can speak`;
      case "liveSpeaking":
        return activeLiveCaption ?? gt`Speaking`;
      case "liveMuted":
        return gt`The agent cannot hear you`;
      case "liveFailed":
        return liveFailureText();
    }
  })();

  const disabledReasonLabel = (() => {
    switch (display.disabledReason) {
      case "openingThread":
        return gt`Conversation is still opening`;
      case "openingMic":
        return gt`Opening microphone`;
      case "sending":
        return gt`You can record once sending finishes`;
      case "thinking":
        return gt`You can record once the agent finishes`;
      case "needsYou":
        return gt`Respond to the request first`;
      case "offline":
        return gt`You can record when the connection returns`;
      case "unavailable":
        return gt`Voice dictation is not set up for this environment`;
      case "busy":
        return gt`Voice input is busy`;
      case null:
        return "";
    }
  })();

  const slotLabel = (slot: VoiceTransportSlot): string => {
    switch (slot.action) {
      case "previous":
        return gt`Previous segment`;
      case "next":
        return gt`Next segment`;
      case "pause":
        return slot.icon === "play" ? gt`Resume reading` : gt`Pause reading`;
      case "replay":
        return gt`Replay last reply`;
      case "stopPlayback":
        return gt`Stop reading`;
      case "record":
        return slot.icon === "send" ? gt`Send recording` : gt`Start recording`;
      case "cancelRecording":
        return gt`Cancel recording`;
      case "saveRecording":
        return gt`Stop and save`;
      case "deleteSaved":
        return gt`Delete recording`;
      case "playSaved":
        return savedPlaying ? gt`Pause recording` : gt`Play recording`;
      case "stopSavedPlayback":
        return gt`Stop playback`;
      case "liveStart":
        return gt`Start voice`;
      case "liveEnd":
        return gt`Stop voice`;
      case "mute":
        return slot.icon === "unmute" ? gt`Unmute microphone` : gt`Mute microphone`;
    }
  };

  const toOverlaySlot = (slot: VoiceTransportSlot): OverlaySlot => ({
    slot: slot.slot,
    action: slot.action,
    icon: slot.icon,
    label: slotLabel(slot),
    enabled: slot.enabled,
    ...(slot.solid ? { solid: true } : {}),
    ...(slot.halo ? { halo: true } : {}),
    ...(slot.callGo ? { callGo: true } : {}),
  });

  const runTransportAction = (action: VoiceTransportAction) => {
    switch (action) {
      case "replay":
        replayLastAssistant();
        return;
      case "playSaved":
        toggleSavedPlayback();
        return;
      case "stopSavedPlayback":
        stopSavedPlayback();
        return;
      case "deleteSaved":
        // Handled locally via inline confirmation in panel
        return;
      default:
        dispatch({ type: "control", action: action as VoiceControlAction });
    }
  };

  const startAssistantAppAccess = () => {
    if (
      options.phoneControl &&
      permitted &&
      preferences._tag === "Success" &&
      preferences.value.assistantAppAccess === true
    ) {
      phoneShare.startAutomatically();
    }
  };

  const overlayAction = useEffectEvent((action: string, sessionId?: string) => {
    if (sessionId !== undefined && sessionId !== overlaySession.current) return;
    if (!overlay.active() && !overlay.opening()) return;
    if (action === "lost" && mode === "read") {
      if (AppState.currentState !== "active") {
        saveRecording();
        routePlayback("pause");
      }
      stopOverlay();
      return;
    }
    if (action === "lost" || action === "end") {
      end();
      return;
    }
    if (!overlay.active()) return;
    switch (action) {
      case "sendSaved":
        sendSavedRecording();
        return;
      case "deleteSavedConfirmed":
        removeSavedRecording();
        return;
      case "playSaved":
        toggleSavedPlayback();
        return;
      case "stopSavedPlayback":
        stopSavedPlayback();
        return;
      case "replay":
        replayLastAssistant();
        return;
      case "cycleSpeed":
        cycleSpeed();
        return;
      case "newThread":
        options.onStartNewThread?.();
        return;
      case "retryRead":
        controls.getSnapshot()?.invoke("retry");
        return;
      case "inputWrite":
        setOverlayInputMode("write");
        return;
      case "inputVoice":
        setOverlayInputMode("voice");
        return;
      case "toggleAutoRead":
        dispatch({ type: "select", mode: mode === "read" ? "write" : "read" });
        return;
      case "assistantActivated":
        assistantOrigin.current = {};
        startAssistantAppAccess();
        return;
      case "phoneShareStart":
        phoneShare.start(false);
        return;
      case "phoneShareStartSingle":
        phoneShare.start(true);
        return;
      case "phoneSharePickApp":
        phoneShare.pickApp();
        return;
      case "phoneShareSettings":
        phoneShare.openSettings();
        return;
      case "phoneShareStop":
        phoneShare.stop();
        return;
      default:
        runTransportAction(action as VoiceTransportAction);
    }
  });
  const submitOverlayText = useEffectEvent((text: string, sessionId?: string) => {
    if (sessionId !== undefined && sessionId !== overlaySession.current) return;
    if (!overlay.active() || !canSendFollowUp) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    setSendingText(true);
    setLastSentTranscript(trimmed);
    setSentAtMs(liveClockNow());
    const current = latestRoute.current;
    const dispatchMode = resolveVoiceDispatchMode(current);
    void sendOverlayText(
      current.thread,
      trimmed,
      mode === "read",
      dispatchMode,
      assistantOrigin.current,
    ).finally(() => {
      if (!disposed.current) setSendingText(false);
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bridge native controls to the active scoped voice session
  useEffect(() => {
    const listener = androidVoiceOverlay?.addListener("onAction", ({ action, sessionId }) =>
      overlayAction(action, sessionId),
    );
    const submitListener = addSubmitTextListener(({ text, sessionId }) =>
      submitOverlayText(text, sessionId),
    );
    return () => {
      listener?.remove();
      submitListener?.remove();
    };
  }, []);

  const speedFormat = new Intl.NumberFormat(formattingLocale);
  const speedLabel = `${speedFormat.format(readAloudVoice.settings.speed)}×`;
  const showSpeed =
    display.kind === "preparingSpeech" || display.kind === "reading" || display.kind === "paused";
  const clockStartedAtMs = (() => {
    switch (display.clock) {
      case "recording":
        return recordingStartedAtMs;
      case "thinking":
        return (
          isoToElapsedRealtimeMs(
            options.activeWorkStartedAt ?? options.thread.runtime?.activityStartedAt,
          ) ?? sentAtMs
        );
      case "live":
        return live.phase === "connected" ? liveStartedAtMs : undefined;
      case "none":
        return undefined;
    }
  })();
  const durationLabel =
    savedRecording &&
    (display.kind === "transcribing" || display.kind === "saved" || display.kind === "sendFailed")
      ? formatLiveDuration(0, savedRecording.durationMs)
      : undefined;

  const badgeLabel = display.savedBadge
    ? gt`Unsent recording`
    : display.pendingBadge
      ? gt`Waiting for you`
      : undefined;

  const trackActionConfig = (() => {
    switch (display.kind) {
      case "needsYou":
      case "agentFailed":
        return {
          trackAction: "open",
          trackActionLabel: gt`Open conversation`,
          trackActionIcon: "open",
        };
      case "saved":
        if (!canSendFollowUp) return {};
        return {
          trackAction: "sendSaved",
          trackActionLabel: gt({ context: "verb, send a voice recording" })`Send`,
          trackActionIcon: "send",
        };
      case "sendFailed":
        if (!canSendFollowUp) return {};
        return {
          trackAction: "sendSaved",
          trackActionLabel: gt`Retry sending`,
          trackActionIcon: "send",
        };
      case "readFailed":
        return {
          trackAction: "retryRead",
          trackActionLabel: gt`Retry`,
          trackActionIcon: "",
        };
      case "liveFailed":
        if (!canStartLiveNow) return {};
        return {
          trackAction: "liveStart",
          trackActionLabel: gt`Retry`,
          trackActionIcon: "",
        };
      default:
        return {};
    }
  })();

  const phoneControlAvailable = Boolean(
    options.phoneControl &&
    androidVoiceOverlay?.startPhoneShare &&
    options.canOperate &&
    options.connected,
  );
  const screenLabel = (() => {
    switch (phoneShare.phase) {
      case "reconnecting":
        return gt`Reconnecting device controls...`;
      case "active":
        return phoneShare.singleApp && phoneShare.appLabel
          ? gt`Access limited to ${{ app: phoneShare.appLabel }}`
          : gt`Agent has access to your apps`;
      case "pickingApp":
        return gt`Open an app and tap to share`;
      case "needsAccessibility":
        return gt`Enable accessibility service for app access`;
      case "off":
        return gt`Allow agent access to apps`;
    }
  })();
  const phoneShareLabel = !phoneShare.assistant
    ? screenLabel
    : phoneShare.screen
      ? `${screenLabel} · ${gt`Media and messages`}`
      : gt`Media and messages`;
  const phoneShareCompactLabel = phoneShare.assistant
    ? phoneShareLabel
    : phoneShare.singleApp && phoneShare.appLabel
      ? phoneShare.appLabel
      : gt`App access active`;
  const phoneShareStopLabel = gt({ context: "verb, stop sharing phone access" })`Stop`;
  const phoneSharePickLabel = gt`Share this app`;
  const phoneShareSettingsLabel = gt`Settings`;

  const effectiveOverlayInputMode: "write" | "voice" = mode === "live" ? "voice" : overlayInputMode;
  const overlaySlots =
    effectiveOverlayInputMode === "write"
      ? transport.slots.filter((slot) => slot.slot !== "red").map(toOverlaySlot)
      : transport.slots.map(toOverlaySlot);

  const snapshot: OverlaySnapshot = {
    title: displayTitle,
    ...(projectTitle ? { projectTitle } : {}),
    environmentId: threadRef.environmentId,
    threadId: threadRef.threadId,
    ...(presentation ? { serverTitle: presentation.entry.target.label } : {}),
    appearance: themeMode === "system" ? "system" : themeAppearance,
    direction,
    mode,
    inputMode: effectiveOverlayInputMode,
    autoRead: mode === "read",
    canRead: options.canRead,
    canToggleAutoRead:
      mode === "read" ? canSelectMode(voiceState, "write") : canSelectMode(voiceState, "read"),
    autoReadLabel: mode === "read" ? gt`Turn off auto read aloud` : gt`Turn on auto read aloud`,
    canSendText: canSendFollowUp,
    writeModeLabel: gt`Write`,
    voiceModeLabel: gt`Speak`,
    writePlaceholder: gt`Write a message…`,
    writeSendLabel: gt({ context: "verb, send a text message" })`Send`,
    ...(replyPreviewText ? { replyPreview: replyPreviewText.slice(0, 2000) } : {}),
    phoneControlAvailable,
    phoneShareState: phoneShare.phase,
    phoneShareActive: phoneShare.active,
    phoneShareLabel,
    phoneShareCompactLabel,
    phoneShareStopLabel,
    phoneSharePickLabel,
    phoneShareSettingsLabel,
    ...(phoneShare.active ? { phoneShareNotice: phoneShareCompactLabel } : {}),
    kind: display.kind,
    tone: display.tone,
    icon:
      effectiveOverlayInputMode === "write" && display.kind === "ready" ? "keyboard" : display.icon,
    workingDots: display.workingDots,
    status: statusWord,
    ...(displayCaption ? { caption: displayCaption } : {}),
    ...(badgeLabel ? { badgeLabel } : {}),
    ...(clockStartedAtMs === undefined ? {} : { clockStartedAtMs }),
    ...(durationLabel ? { durationLabel } : {}),
    ...(showSpeed ? { speedLabel, speedAccessibilityLabel: gt`Reading speed` } : {}),
    ...(display.kind === "ready" && options.onStartNewThread
      ? { newThreadLabel: gt`New thread` }
      : {}),
    ...trackActionConfig,
    ...(playback?.index === undefined ? {} : { segmentIndex: playback.index }),
    ...(playback?.count === undefined ? {} : { segmentCount: playback.count }),
    savedPlaying,
    savedPlaybackProgress,
    deletePromptLabel: gt`Delete recording?`,
    deleteConfirmLabel: gt({ context: "verb, delete a voice recording" })`Delete`,
    deleteCancelLabel: gt`Back`,
    ...(disabledReasonLabel ? { disabledReasonLabel } : {}),
    callLayout: effectiveOverlayInputMode === "write" ? false : transport.callLayout,
    slots: overlaySlots,
    ...(transport.compactSecondary
      ? { compactSecondary: toOverlaySlot(transport.compactSecondary) }
      : {}),
    compactRed:
      effectiveOverlayInputMode === "write"
        ? {
            slot: "red",
            action: "expandWrite",
            icon: "keyboard",
            label: gt`Write`,
            enabled: true,
          }
        : toOverlaySlot(transport.compactRed),
    panelTitle:
      mode === "live"
        ? isPcmLive
          ? gt`Live`
          : gt`Codex Live`
        : mode === "write"
          ? gt`T3 Code`
          : gt`Read aloud`,
    collapseLabel: gt`Collapse voice controls`,
    openLabel: gt`Open conversation`,
    endLabel: gt`End voice controls`,
  };
  const overlaySnapshot = JSON.stringify(snapshot);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publish only changed snapshots to the native overlay
  useEffect(() => {
    if (!floating) return;
    void androidVoiceOverlay
      ?.update({
        ...(JSON.parse(overlaySnapshot) as OverlaySnapshot),
        sessionId: overlaySession.current,
        microphoneService: microphoneOverlay.current,
      })
      .catch(() => endCurrent());
  }, [floating, overlaySnapshot]);

  const beginOverlay = async (goal?: AssistantMode) => {
    const canOpen = () =>
      navigation.isFocused() &&
      canOpenVoiceOverlay({
        ...voiceState,
        floating: overlay.active(),
        overlayOpening: overlay.opening(),
      });
    if (!canOpen()) return;
    const requested = goal ?? assistantGoal;
    const sessionId = options.surface ?? uuidv4();
    // Android only grants a service the microphone while the app is visible, so take it before any recording.
    const microphoneService =
      !!options.surface ||
      (mode !== "write" && overlayNeedsMicrophone(mode, recordingBusy || primaryButton)) ||
      (await microphoneGranted());
    if (!canOpen()) return;
    const initialInputMode: "write" | "voice" = mode === "write" ? "write" : "voice";
    setOverlayInputMode(initialInputMode);
    overlaySession.current = sessionId;
    microphoneOverlay.current = microphoneService;
    if (mode === "read" || mode === "write") setOverlayPlaybackTarget(threadRef);
    const initialSlots =
      initialInputMode === "write"
        ? transport.slots.filter((slot) => slot.slot !== "red").map(toOverlaySlot)
        : transport.slots.map(toOverlaySlot);
    return overlay.open({
      snapshot: {
        ...snapshot,
        inputMode: initialInputMode,
        slots: initialSlots,
        callLayout: initialInputMode === "write" ? false : transport.callLayout,
        compactRed:
          initialInputMode === "write"
            ? {
                slot: "red",
                action: "expandWrite",
                icon: "keyboard",
                label: gt`Write`,
                enabled: true,
              }
            : toOverlaySlot(transport.compactRed),
        sessionId,
        microphoneService,
      },
      valid: () => {
        const route = latestRoute.current;
        return (
          !disposed.current &&
          overlaySession.current === sessionId &&
          navigation.isFocused() &&
          route.threadRef.environmentId === threadRef.environmentId &&
          route.threadRef.threadId === threadRef.threadId &&
          route.canOperate &&
          route.connected &&
          (mode !== "live" ||
            (route.liveTransport !== undefined && (requested !== "live" || !route.liveBlocked))) &&
          (mode !== "read" || route.canRead || messageReading)
        );
      },
      async ready() {
        if (mode === "read") {
          if (messageReading) {
            try {
              await setAudioModeAsync({ shouldPlayInBackground: true });
            } catch {
              if (overlaySession.current === sessionId) end();
              return;
            }
            if (!overlay.active() || overlaySession.current !== sessionId) return;
          }
        }
        const currentRead = controls.getSnapshot();
        if (requested) void androidVoiceOverlay?.setOverlayVisible?.(true, true);
        if (!externalStart.current && (requested === "read" || requested === "resume")) {
          setAssistantGoal(null);
          if (!options.surface) void androidVoiceOverlay?.returnToPreviousApp?.();
        }
        dispatchVoiceEvent(
          {
            ...voiceState,
            readEnabled:
              (requested === "resume" && messageReading) ||
              (currentRead !== null && readAloudEnabled(currentRead.state)),
          },
          { type: "overlayReady" },
          adapters,
        );
      },
      changed(status) {
        setOverlayPending(status === "opening");
        setFloating(status === "active");
        if (status === "opening" || status === "active") {
          setOverlayError(null);
        } else {
          clearOverlayPlaybackTarget(threadRef);
          overlaySession.current = undefined;
          microphoneOverlay.current = false;
          externalStart.current?.finish(false);
          setOverlayError(status);
          setAssistantGoal(null);
        }
      },
    });
  };
  const onForeground = useEffectEvent(() => {
    if (overlay.active()) void androidVoiceOverlay?.setOverlayVisible?.(false);
    dispatch({ type: "resume" });
  });

  const launchAssistant = useEffectEvent((request: AssistantRequest) => {
    if (!permitted || !sameAssistantTarget(request.ref, threadRef)) {
      return;
    }
    const goal = request.mode;
    const targetMode = goal === "resume" ? (liveBusy ? "live" : "read") : goal;
    if (!takeAssistantVoice(request, threadRef)) return;
    const external = request.external;
    if (external && (voiceBusy || recording.phase() !== "idle" || overlay.opening()))
      return external.finish(false, true);
    if (
      !canSelectMode(voiceState, targetMode) ||
      (goal === "live" && options.liveBlocked) ||
      (external &&
        (!external.valid() ||
          options.blocked ||
          (goal === "live" ? !voiceState.canLive : !voiceState.canRead)))
    ) {
      external?.finish(false);
      return;
    }
    assistantOrigin.current = request.wakeWord ? { wakeWord: request.wakeWord } : {};
    if (external?.surfaceId && external.mode === "record" && !external.recordingId)
      return external.finish(false);
    if (!request.skipAppAccess) startAssistantAppAccess();
    if (external?.surfaceId) routePlayback("stopCurrent");
    if (external) {
      externalStart.current = external;
      external.abort = () => {
        if (externalStart.current !== external) return;
        externalStart.current = null;
        if (assistantLiveStarted.current) {
          if (goal === "live") void live.stop();
          else {
            recording.cancel();
            void cancelVoiceInput(session, owner);
          }
        }
        if (!disposed.current) setAssistantGoal(null);
      };
      if (overlay.active()) void androidVoiceOverlay?.setOverlayVisible?.(true, true);
    }
    if (!external && overlay.active()) {
      if (!options.surface) void androidVoiceOverlay?.returnToPreviousApp?.();
      return;
    }
    assistantLiveStarted.current = false;
    if (goal === "resume" && messageReading && mode === "write") {
      options.dismissKeyboard();
      changeMode("read");
    } else {
      dispatch({ type: "select", mode: targetMode });
    }
    setAssistantGoal(goal);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consume the local assistant request after the scoped thread and its permissions are ready
  useEffect(() => {
    if (
      !assistantRequest ||
      !permitted ||
      Boolean(assistantRequest.surface) !== Boolean(options.surface)
    )
      return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) launchAssistant(assistantRequest);
    });
    return () => {
      cancelled = true;
    };
  }, [assistantRequest, permitted, options.surface]);
  const syncAssistantOverlay = useEffectEvent(
    (
      goal: AssistantMode,
      phase: typeof live.phase,
      canStart: boolean,
      readyForMessage: boolean,
      busy: boolean,
    ) => {
      const external = externalStart.current;
      if (external && (!external.valid() || !permitted || !navigation.isFocused()))
        return external.finish(false);
      if (goal !== assistantGoal || !permitted || mode === "write") return;
      if (external && overlay.active()) {
        if (!canBackground()) return external.finish(false);
        if (!assistantLiveStarted.current && (busy || recording.phase() !== "idle"))
          return external.finish(false, true);
        if (external.mode === "record") {
          if (!assistantLiveStarted.current && readyForMessage && mode === "read") {
            assistantLiveStarted.current = true;
            startRecording(true, external);
          }
          return;
        }
      }
      if (goal === "live" && overlay.active()) {
        if (
          !assistantLiveStarted.current &&
          phase === "idle" &&
          (options.surface || AppState.currentState === "active") &&
          canStart
        ) {
          assistantLiveStarted.current = true;
          dispatch({ type: "control", action: "liveStart" });
        }
        if (phase === "connected") {
          externalStart.current = null;
          external?.finish(true);
          if (external) playButtonCue("on");
          setAssistantGoal(null);
          if (!options.surface) void androidVoiceOverlay?.returnToPreviousApp?.();
        }
        if (phase === "error") {
          external?.finish(false);
          setAssistantGoal(null);
        }
        return;
      }
      if (
        !overlay.active() &&
        !overlay.opening() &&
        (options.surface || AppState.currentState === "active")
      ) {
        void beginOverlay(goal);
      }
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prepare the service only after the selected voice mode is mounted
  useEffect(() => {
    if (
      !assistantGoal ||
      (mode === "write" && permitted) ||
      (floating && assistantGoal !== "live" && !externalStart.current)
    ) {
      return;
    }
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled)
        syncAssistantOverlay(
          assistantGoal,
          live.phase,
          canStartLiveNow,
          canRecordNow && automatic && readReady,
          voiceBusy,
        );
    });
    return () => {
      cancelled = true;
    };
  }, [
    assistantGoal,
    mode,
    permitted,
    floating,
    live.phase,
    canStartLiveNow,
    canRecordNow,
    automatic,
    readReady,
    voiceBusy,
  ]);

  const releaseRoute = useEffectEvent(() => {
    const preserveShare = phoneShare.assistant && !denied;
    if (preserveShare) phoneShare.stopScreen();
    else phoneShare.stop();
    if (denied || (!automatic && !messageReading)) {
      leaveCurrent();
      return;
    }
    saveRecording();
    if (overlay.active() || overlay.opening()) stopOverlay(preserveShare);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- route and native lifecycle own active audio
  useEffect(() => {
    disposed.current = false;
    const subscription = AppState.addEventListener("change", (state) => {
      if (options.surface) return;
      if (state === "background") {
        externalStart.current?.finish(false);
        closeOnBackground();
      }
      if (state === "active") onForeground();
    });
    return () => {
      disposed.current = true;
      externalStart.current?.finish(false);
      cancelHeldDeliveryDelay.current?.();
      subscription.remove();
      releaseRoute();
    };
  }, [cancelHeldDeliveryDelay, options.surface]);

  return {
    mode,
    display,
    transport,
    slotLabel,
    statusWord,
    caption: displayCaption,
    badgeLabel,
    clockStartedAtMs,
    durationLabel,
    speedLabel: showSpeed ? speedLabel : undefined,
    cycleSpeed,
    segmentIndex: playback?.index ?? 0,
    segmentCount: playback?.count ?? 0,
    disabledReasonLabel,
    audioLevels: dictation.audioLevels,
    savedPlaying,
    savedPlaybackProgress,
    sendSavedRecording,
    removeSavedRecording,
    retryRead: () => controls.getSnapshot()?.invoke("retry"),
    saved:
      savedRecording && delivery === null && !recordingBusy
        ? {
            recording: savedRecording,
            failure: failureText(),
            canSend: canSendFollowUp,
            send: sendSavedRecording,
            remove: removeSavedRecording,
            suspendReading: () =>
              controls.getSnapshot()?.suspendForRecording() ?? Promise.resolve(false),
            resumeReading: () => void controls.getSnapshot()?.resumeAfterRecording(),
          }
        : undefined,
    select: (next: VoiceMode) => dispatch({ type: "select", mode: next }),
    canSelect: (next: VoiceMode) => canSelectMode(voiceState, next),
    runTransport: runTransportAction,
    end,
    floating,
    beginOverlay,
    overlayPending,
    overlayError,
    overlayAvailable: androidVoiceOverlay !== null,
    phoneShare: {
      active: phoneShare.active,
      label: phoneShareLabel,
      available: phoneControlAvailable || phoneShare.active || phoneShare.reconnecting,
      reconnecting: phoneShare.reconnecting,
      stop: phoneShare.stop,
      toggle: () =>
        Dialog.alert(
          gt`Share with this thread`,
          gt`Media and local alerts work while locked. Reading and replying require unlocking. Requested messages go to the server, model and chat history.`,
          [
            phoneShare.screen
              ? { text: gt`Stop app access`, onPress: phoneShare.stopScreen }
              : { text: gt`Allow agent access to apps`, onPress: () => phoneShare.start(false) },
            phoneShare.assistant
              ? { text: gt`Stop media and messages`, onPress: phoneShare.stopAssistant }
              : {
                  text: gt`Media and messages`,
                  onPress: () => {
                    if (!options.phoneAssistant)
                      return Dialog.alert(gt`Update the server to use media and messages.`);
                    const name = "{rule}";
                    phoneShare.startAssistant({
                      title: gt`Media and messages`,
                      stop: gt`Stop sharing`,
                      phrase: gt`New message`,
                      namedPhrase: gt`Message from ${{ name }}`,
                      failed: () =>
                        Dialog.alert(
                          gt`Enable notifications and notification access in Android settings.`,
                        ),
                    });
                  },
                },
            ...(phoneShare.screen || phoneShare.assistant
              ? [{ text: gt`Stop sharing`, onPress: phoneShare.stop }]
              : []),
            { text: gt`Cancel`, style: "cancel" },
          ],
        ),
    },
  };
}
