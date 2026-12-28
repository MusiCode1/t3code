import { useVoicePresentation } from "./useVoicePresentation";
import { useThreadVoiceRecording } from "./useThreadVoiceRecording";
import { extractFeedVoiceContext } from "@t3tools/client-runtime/voice-controls/feed";
import { setAudioModeAsync } from "expo-audio";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { voiceInputBlocksSubmission } from "@t3tools/client-runtime/voice-input";
import { useGT } from "gt-react-native";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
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
  type OverlayFailure,
  type VoiceControlState,
  type VoiceEffect,
  type VoiceEvent,
  type VoiceMode,
  resolveVoiceDispatchMode,
  type VoiceDispatchContext,
  type VoiceControlAction,
} from "@t3tools/client-runtime/voice-controls/voiceControls";
import {
  addRecordingEndedListener,
  androidVoiceOverlay,
  liveClockNow,
  microphoneGranted,
  prepareAndroidVoiceOverlay,
  type OverlaySnapshot,
  addRecordingTickListener,
  addSubmitTextListener,
} from "./io/androidVoiceOverlay";
import { rememberReadMode, useReadModeRemembered } from "./io/readModeThread";
import { assistantRecovery } from "./io/savedRecordingStore";
import { clearOverlayPlaybackTarget, setOverlayPlaybackTarget } from "./io/voiceOverlayPlayback";
import { createVoiceOverlayLease } from "./io/voiceOverlayLease";
import {
  dispatchVoiceEvent,
  dispatchVoiceCommand,
} from "@t3tools/client-runtime/voice-controls/voiceControlDispatcher";
import { sendOverlayText } from "./io/sendVoiceTranscript";
import { useAtomValue } from "@effect/atom-react";
import { READ_ALOUD_SPEEDS } from "@t3tools/contracts/readAloud";
import type { VoiceTransport } from "@t3tools/contracts/voice";
import type { PhoneAssistantContext } from "@t3tools/contracts/composerContext";
import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import * as Dialog from "../../components/ui/Dialog";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { environmentProjects } from "../../state/projects";
import { useTimelineVisibleTurnItems } from "../../state/use-thread-detail";
import { useAtomCommand } from "../../state/use-atom-command";
import { playButtonCue } from "./io/androidMediaButtons";
import { alertReadAloudError } from "../read-aloud/ReadAloudButton";
import { useThreadReadAloudSettings } from "../read-aloud/useThreadReadAloudSettings";
import { playbackOptions } from "../read-aloud/voiceCatalogSelection";
import { activeVoiceTransport } from "@t3tools/client-runtime/voice-controls/voiceCall";
import { usePcmRealtimeVoice } from "./usePcmRealtimeVoice";
import {
  messageInThread,
  messagePlaybackId,
} from "@t3tools/client-runtime/voice-controls/messagePlayback";
import type { VoiceTransportAction } from "@t3tools/client-runtime/voice-controls/voiceState";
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

export function useThreadVoiceControls(
  options: ThreadVoiceControlsOptions,
  focused: boolean,
  navigation: { isFocused(): boolean },
) {
  const { threadRef } = options;
  const gt = useGT();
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
  const [sendingText, setSendingText] = useState(false);
  const phoneShare = usePhoneShare(threadRef);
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
  const preferences = useAtomValue(mobilePreferencesAtom);
  const buttonQuiet =
    preferences._tag === "Success" && preferences.value.assistantButtonSilence
      ? (preferences.value.assistantQuiet ?? 2000)
      : 0;
  const permitted = focused && options.canOperate && options.connected;
  const message = useMessagePlayback(threadRef);

  const recording = useThreadVoiceRecording({
    options,
    currentRoute: () => latestRoute.current,
    isFocused: () => navigation.isFocused(),
    isDisposed: () => disposed.current,
    controls,
    message,
    mode,
    automatic,
    permitted,
    sendingText,
    buttonQuiet,
    dictation,
    canBackground,
    origin: (external) =>
      external || options.surface || overlay.active() ? assistantOrigin.current : undefined,
    onExternalStart(external) {
      externalStart.current = null;
      external.finish(true);
      setAssistantGoal(null);
    },
  });
  const {
    nativeCapture,
    recordingPhase,
    recordingBusy,
    delivery,
    savedRecording,
    savedPlaying,
    savedPlaybackProgress,
    canSendFollowUp,
    cancelHeldDeliveryDelay,
    toggleSavedPlayback,
    stopSavedPlayback,
    sendSavedRecording,
    removeSavedRecording,
    startRecording,
    saveRecording,
  } = recording;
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
  const keepScreenOnForReadMode = focused && mode === "read";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read mode stays awake while waiting for the next reply.
  useEffect(
    () => (keepScreenOnForReadMode ? keepScreenAwakeWhileForeground() : undefined),
    [keepScreenOnForReadMode],
  );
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
    finishRecording: recording.finishRecording,
    saveRecording,
    cancelAndResumeRecording: recording.cancelAndResumeRecording,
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

  const {
    display,
    transport,
    slotLabel,
    statusWord,
    displayCaption,
    badgeLabel,
    clockStartedAtMs,
    durationLabel,
    speedLabel,
    disabledReasonLabel,
    failureText,
    snapshot,
    phoneShareLabel,
    phoneControlAvailable,
    canRecordNow,
    canStartLiveNow,
    overlayControls,
  } = useVoicePresentation({
    options,
    voiceState,
    displayTitle,
    projectTitle,
    timelineItems,
    read,
    message,
    readAloudVoice,
    live,
    liveStartedAtMs,
    isPcmLive,
    overlayInputMode,
    recording,
    sendingText,
    dictationAvailable: dictation.isAvailable,
    phoneShare,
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
    recording.noteTextSent(trimmed);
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
    return overlay.open({
      snapshot: {
        ...snapshot,
        ...overlayControls(initialInputMode),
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
            recording.abort();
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
  }, [cancelHeldDeliveryDelay, disposed, options.surface]);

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
    speedLabel,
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
