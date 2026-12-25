import { useIsFocused, useNavigation } from "@react-navigation/native";
import { setAudioModeAsync } from "expo-audio";
import {
  AuthOrchestrationOperateScope,
  type ScopedThreadRef,
  type VoiceTransport,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { voiceInputBlocksSubmission } from "@t3tools/client-runtime/voice-input";
import { useGT, useMessages } from "gt-react-native";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { messageFromError, resolveMarkedText } from "@t3tools/client-runtime/errors";

import { useUiLanguage } from "../../i18n";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useEnvironmentPresentation } from "../../state/presentation";
import { useEnvironmentScopeDenied } from "../../state/session";
import { uuidv4 } from "../../lib/uuid";
import {
  type AssistantMode,
  registerForegroundVoice,
  takeAssistantVoice,
  useAssistantRequest,
  type AssistantRequest,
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
import { usePcmRealtimeVoice } from "./usePcmRealtimeVoice";
import { useGlobalVoiceInput } from "../voice-input/VoiceInputProvider";
import {
  canOpenVoiceOverlay,
  canSelectMode,
  overlayNeedsMicrophone,
  voiceButtons,
  type VoiceControlIntent,
  type VoiceControlState,
  type VoiceEffect,
  type VoiceEvent,
  type VoiceMode,
} from "./core/voiceControls";
import {
  addRecordingEndedListener,
  androidVoiceOverlay,
  liveClockNow,
  microphoneGranted,
  prepareAndroidVoiceOverlay,
  type OverlaySnapshot,
} from "./io/androidVoiceOverlay";
import { cancelVoiceInput, captureVoiceInput, saveVoiceInput } from "./io/captureVoiceInput";
import { rememberReadMode, useReadModeRemembered } from "./io/readModeThread";
import { recordingService, requestRecordingNotification } from "./io/recordingService";
import { savedRecordings, useSavedRecording } from "./io/savedRecordingStore";
import { transcribeRecording } from "./io/transcribeRecording";
import {
  createVoiceRecording,
  type DeliveryPorts,
  type RecordingFailure,
} from "./io/voiceRecording";
import { clearOverlayPlaybackTarget, setOverlayPlaybackTarget } from "./io/voiceOverlayPlayback";
import { createVoiceOverlayLease, type OverlayFailure } from "./io/voiceOverlayLease";
import { dispatchVoiceEvent } from "./voiceControlDispatcher";
import { readVoiceTargetAccess, sendVoiceTranscript } from "./io/sendVoiceTranscript";

export interface ThreadVoiceControlsOptions {
  readonly thread: EnvironmentThreadShell;
  readonly threadRef: ScopedThreadRef;
  readonly canOperate: boolean;
  readonly canRead: boolean;
  readonly canLive: boolean;
  readonly liveTransport?: VoiceTransport | undefined;
  readonly connected: boolean;
  readonly blocked: boolean;
  readonly pendingRequest: boolean;
  readonly onModeChange: (mode: VoiceMode) => void;
  readonly dismissKeyboard: () => void;
}

export function useThreadVoiceControls(options: ThreadVoiceControlsOptions) {
  const { threadRef } = options;
  const { controls, snapshot: read } = useReadAloudThreadSession(threadRef);
  const gt = useGT();
  const { themeAppearance } = useAppearancePreferences();
  const { direction } = useUiLanguage();
  const { presentation } = useEnvironmentPresentation(threadRef.environmentId);
  const assistantRequest = useAssistantRequest();
  const [assistantGoal, setAssistantGoal] = useState<AssistantMode | null>(null);
  const overlaySession = useRef<string | undefined>(undefined);
  const microphoneOverlay = useRef(false);
  const assistantLiveStarted = useRef(false);
  const [recordingStartedAtMs, setRecordingStartedAtMs] = useState<number>();
  const navigation = useNavigation();
  const focused = useIsFocused();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- open speech settings on the most recently focused conversation's server
  useEffect(() => {
    if (focused) rememberReadingEnvironment(threadRef.environmentId);
  }, [focused, threadRef.environmentId]);
  const remembered = useReadModeRemembered(threadRef);
  const [chosenMode, setChosenMode] = useState<VoiceMode>();
  const mode = chosenMode ?? (remembered ? "read" : "write");
  const showMode = useEffectEvent(options.onModeChange);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the screen lays out its composer around the mode, including one restored from storage
  useLayoutEffect(() => {
    showMode(mode);
    return () => showMode("write");
  }, [mode]);
  const [floating, setFloating] = useState(false);
  const [overlayPending, setOverlayPending] = useState(false);
  const [overlayError, setOverlayError] = useState<OverlayFailure | null>(null);
  const [delivery, setDelivery] = useState<"opening" | "transcribing" | "sending" | null>(null);
  const [failure, setFailure] = useState<RecordingFailure | null>(null);
  const [lockedRecording, setLockedRecording] = useState(true);
  const savedRecording = useSavedRecording(threadRef);
  const resolveMessage = useMessages();
  const [liveStartedAtMs, setLiveStartedAtMs] = useState<number>();
  const [overlay] = useState(() =>
    createVoiceOverlayLease({
      prepare: prepareAndroidVoiceOverlay,
      start: (snapshot) => androidVoiceOverlay?.start(snapshot) ?? Promise.resolve(false),
      stop: (sessionId, cancelReturn) =>
        (sessionId && androidVoiceOverlay?.stop(sessionId, cancelReturn)) || Promise.resolve(),
    }),
  );
  const disposed = useRef(false);
  const [recording] = useState(createVoiceRecording);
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
  const live = options.liveTransport === "pcm" ? pcmLive : codexLive;
  const dictation = useGlobalVoiceInput();
  const { session } = dictation;
  const owner = JSON.stringify(["voice-controls", threadRef.environmentId, threadRef.threadId]);
  const recordingPhase = dictation.ownerKey === owner ? dictation.state.phase : "idle";
  const recordingBusy = dictation.ownerKey === owner && dictation.isBusy;
  const liveBusy = live.phase !== "idle" && live.phase !== "error";
  const permitted = focused && options.canOperate && options.connected;
  const denied = useEnvironmentScopeDenied(threadRef.environmentId, AuthOrchestrationOperateScope);
  const keepScreenOnForReadMode = focused && mode === "read";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read mode stays awake while waiting for the next reply.
  useEffect(
    () => (keepScreenOnForReadMode ? keepScreenAwakeWhileForeground() : undefined),
    [keepScreenOnForReadMode],
  );
  const message = useMessagePlayback(threadRef);
  const messageReading = message !== undefined;
  const automatic = read !== null && readAloudEnabled(read.state);
  const readEnabled = messageReading || automatic;
  const readReady = read?.state.controller.kind === "active";
  const activeVoice = liveBusy || messageReading || automatic || recordingBusy;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register the currently focused native voice owner for system assistant launches
  useEffect(() => {
    if (focused && activeVoice) return registerForegroundVoice(threadRef);
  }, [focused, activeVoice, threadRef]);
  const playback = message?.playback ?? read?.state.playback;
  const voiceState: VoiceControlState = {
    mode,
    liveBusy,
    recordingBusy: recordingBusy || delivery !== null,
    canRead: permitted && options.canRead && read !== null,
    canLive: permitted && options.canLive,
    permitted,
    blocked: options.blocked,
    audioInputBusy: dictation.isBusy,
    canStartLive: live.canStart,
    liveConnected: live.phase === "connected",
    liveStopping: live.phase === "stopping",
    muted: live.muted,
    recording: recordingPhase === "recording",
    recordingPreparing: delivery === "opening",
    recordingSending: delivery === "transcribing" || delivery === "sending",
    canRecord: Boolean((readReady || messageReading) && dictation.isAvailable),
    messageReading,
    readEnabled: automatic,
    playback: playback ?? undefined,
    floating,
    overlayOpening: overlayPending,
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
        if (recording.transcript) return recording.transcript;
        const transcript = await transcribeRecording(recording.uri, signal);
        if (transcript) savedRecordings.setTranscript(id, transcript);
        return transcript;
      },
      async send(id, text, signal) {
        const recording = savedRecordings.get(id);
        if (!recording) return false;
        const outcome = await sendVoiceTranscript(
          latestRoute.current.thread,
          recording,
          text,
          signal,
        );
        if (outcome === "refused") savedRecordings.renewCommand(id);
        return outcome === "sent";
      },
      sent: savedRecordings.remove,
      progress(phase) {
        if (phase === "opening") session.setOwnerFocused(owner, true);
        if (disposed.current) return;
        setDelivery(phase);
        setFailure(null);
      },
      failed(reason) {
        if (!disposed.current) setFailure(reason);
      },
      finished() {
        session.setOwnerFocused(owner, false);
        if (disposed.current) return;
        setDelivery(null);
        setRecordingStartedAtMs(undefined);
      },
    };
  };
  const captureRecording = (signal: AbortSignal) =>
    captureVoiceInput({
      session,
      recordings: savedRecordings,
      owner,
      target: threadRef,
      signal,
      allowBackground: () => canBackground() || recordingService.held(),
      onStarted() {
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
  const startRecording = () => {
    const currentRead = controls.getSnapshot();
    if (!currentRead || voiceInputBlocksSubmission(session.getSnapshot().state)) return;
    if (message) message.invoke("stopCurrent");
    setLockedRecording(true);
    void recording.start({
      ...deliveryPorts(),
      playbackRequested: currentRead.state.playback?.requested === true,
      stopCurrent: () => currentRead.invoke("stopCurrent"),
      async suspend() {
        await requestRecordingNotification();
        return message ? true : currentRead.suspendForRecording();
      },
      capture: captureRecording,
    });
  };
  const sendSavedRecording = () => {
    if (savedRecording) void recording.deliver(deliveryPorts(), savedRecording.id);
  };
  const saveRecording = () => {
    const phase = recording.phase();
    if (phase === "capturing") void saveVoiceInput(session, owner);
    else if (phase === "delivering") recording.cancel();
  };
  const changeMode = (next: VoiceMode) => {
    if (!disposed.current) setChosenMode(next);
    rememberReadMode(threadRef, next === "read");
  };
  const stopOverlay = () => {
    overlay.stop(!disposed.current);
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
    finishRecording: () => void session.controller.stop(),
    saveRecording,
    cancelAndResumeRecording: () => {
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
      adapters,
    );
  const primaryButton = usePrimaryButton({ state: voiceState, canBackground, dispatch });
  const end = () => dispatch({ type: "end" });
  const endCurrent = useEffectEvent(end);
  const leaveCurrent = useEffectEvent(() => dispatch({ type: "leave" }));
  const goOffline = useEffectEvent(() => dispatch({ type: "offline" }));
  const resumeReadMode = useEffectEvent(() => dispatch({ type: "resume" }));
  const closeOnBackground = useEffectEvent(() => {
    if (overlay.active()) void androidVoiceOverlay?.setOverlayVisible?.(true);
    dispatch({ type: "background" });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- losing the route or scope releases native audio; losing the connection only ends a live call
  useEffect(() => {
    if (!focused || denied) leaveCurrent();
    else if (!permitted) goOffline();
  }, [focused, denied, permitted]);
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
  const labels: Record<VoiceControlIntent, string> = {
    stopPlayback: gt`Stop reading`,
    previous: gt`Previous segment`,
    pause: gt`Pause reading`,
    resumeReading: gt`Resume reading`,
    next: gt`Next segment`,
    record: gt`Start recording`,
    sendRecording: gt`Send recording`,
    sendingRecording: gt`Sending…`,
    openingMicrophone: gt`Opening microphone`,
    cancelRecording: gt`Cancel recording`,
    mute: gt`Mute microphone`,
    unmute: gt`Unmute microphone`,
    liveEnd: gt`Stop voice`,
    cancelLive: gt`Cancel`,
    liveStart: gt`Start voice`,
  };
  const buttons = voiceButtons(voiceState).map((button) => ({
    ...button,
    label: labels[button.intent],
  }));
  const isPcmLive = options.liveTransport === "pcm";
  const liveStatus = {
    idle: isPcmLive ? gt`Live` : gt`Codex Live`,
    microphone: gt`Opening microphone`,
    signaling: isPcmLive ? gt`Starting voice` : gt`Waiting for Codex`,
    loading: gt`Loading conversation…`,
    connecting: gt`Connecting voice audio`,
    connected: live.muted ? gt`Microphone muted` : gt`Listening`,
    stopping: gt`Stopping voice`,
    error: {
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
        ? gt`Live is unavailable in Approval required or Plan mode`
        : gt`Codex Live requires Approval required mode in this experiment`,
    }[live.failure ?? "signaling"],
  }[live.phase];
  const readStatus =
    recordingBusy || recordingPhase === "error"
      ? (dictation.state.error ??
        (recordingPhase === "recording"
          ? lockedRecording
            ? gt`Recording`
            : gt`Recording. It stops and is saved if you leave the app.`
          : gt`Transcribing…`))
      : delivery !== null
        ? {
            opening: gt`Opening microphone`,
            transcribing: gt`Transcribing…`,
            sending: gt`Sending…`,
          }[delivery]
        : !options.connected
          ? gt`Reconnecting…`
          : !readEnabled
            ? gt`Read aloud is unavailable for this thread`
            : (!messageReading && !readReady) || playback?.waiting
              ? gt`Preparing speech`
              : playback && !playback.requested
                ? gt`Read aloud paused`
                : gt`Read aloud`;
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
        if (!(failure.error instanceof Error)) return gt`Could not transcribe this recording.`;
        const { message, i18nMessage } = messageFromError(failure.error);
        return i18nMessage === undefined ? message : resolveMarkedText(i18nMessage, resolveMessage);
      }
      case "no-speech":
        return gt`No speech was detected.`;
      case "send":
        return gt`Voice message could not be sent`;
    }
  };
  const status = mode === "live" ? liveStatus : readStatus;
  const caption =
    mode === "live"
      ? live.captions.findLast((entry) => !entry.final)?.text
      : mode === "read"
        ? playback?.currentText
        : undefined;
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
    const control = buttons.find((entry) => entry.action === action);
    if (control) dispatch({ type: "control", action: control.action });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bridge native controls to the active scoped voice session
  useEffect(() => {
    const listener = androidVoiceOverlay?.addListener("onAction", ({ action, sessionId }) =>
      overlayAction(action, sessionId),
    );
    return () => listener?.remove();
  }, []);
  const startedAtMs = live.phase === "connected" ? liveStartedAtMs : undefined;
  const microphone =
    live.phase === "connected" && live.muted
      ? "muted"
      : recordingPhase === "recording" ||
          live.phase === "connected" ||
          live.phase === "connecting" ||
          live.phase === "signaling" ||
          live.phase === "loading"
        ? "active"
        : "off";
  const snapshot: OverlaySnapshot = {
    title: options.thread.title,
    environmentId: threadRef.environmentId,
    threadId: threadRef.threadId,
    ...(presentation ? { serverTitle: presentation.entry.target.label } : {}),
    appearance: themeAppearance,
    direction,
    mode: mode === "live" ? "live" : "read",
    ...(recordingStartedAtMs === undefined ? {} : { recordingStartedAtMs }),
    status: options.pendingRequest ? gt`Open the conversation to continue` : status,
    microphone,
    microphoneLabel:
      microphone === "muted"
        ? gt`Microphone muted`
        : microphone === "active"
          ? gt`Microphone active`
          : "",
    ...(caption && !options.pendingRequest ? { caption } : {}),
    ...(startedAtMs === undefined ? {} : { liveStartedAtMs: startedAtMs }),
    panelTitle: mode === "live" ? (isPcmLive ? gt`Live` : gt`Codex Live`) : gt`Read aloud`,
    collapseLabel: gt`Collapse voice controls`,
    openLabel: gt`Open conversation`,
    endLabel: gt`End voice controls`,
    controls: buttons.map((control) => ({
      ...control,
      glyph: {
        liveStart: "▶",
        liveEnd: "×",
        cancelLive: "×",
        mute: "◉",
        unmute: "⊘",
        record: "●",
        sendRecording: "↑",
        sendingRecording: "…",
        openingMicrophone: "…",
        cancelRecording: "×",
        previous: "⏮",
        pause: "Ⅱ",
        resumeReading: "▶",
        next: "⏭",
        stopPlayback: "■",
      }[control.intent],
    })),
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
    const sessionId = uuidv4();
    // Android only grants a service the microphone while the app is visible, so take it before any recording.
    const microphoneService =
      overlayNeedsMicrophone(mode, recordingBusy || primaryButton) || (await microphoneGranted());
    if (!canOpen()) return;
    overlaySession.current = sessionId;
    microphoneOverlay.current = microphoneService;
    if (mode === "read") setOverlayPlaybackTarget(threadRef);
    return overlay.open({
      snapshot: { ...snapshot, sessionId, microphoneService },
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
          (mode !== "live" || (route.canLive && (requested !== "live" || !route.blocked))) &&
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
        if (requested === "read" || requested === "resume") {
          setAssistantGoal(null);
          void androidVoiceOverlay?.returnToPreviousApp?.();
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
    if (!canSelectMode(voiceState, targetMode) || (goal === "live" && options.blocked)) return;
    if (overlay.active()) {
      void androidVoiceOverlay?.returnToPreviousApp?.();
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
    if (!assistantRequest || !permitted) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) launchAssistant(assistantRequest);
    });
    return () => {
      cancelled = true;
    };
  }, [assistantRequest, permitted]);
  const syncAssistantOverlay = useEffectEvent(
    (goal: AssistantMode, phase: typeof live.phase, canStart: boolean) => {
      if (goal !== assistantGoal || !permitted || mode === "write") return;
      if (goal === "live" && overlay.active()) {
        if (
          !assistantLiveStarted.current &&
          phase === "idle" &&
          AppState.currentState === "active" &&
          canStart
        ) {
          assistantLiveStarted.current = true;
          dispatch({ type: "control", action: "liveStart" });
        }
        if (phase === "connected") {
          setAssistantGoal(null);
          void androidVoiceOverlay?.returnToPreviousApp?.();
        }
        if (phase === "error") setAssistantGoal(null);
        return;
      }
      if (!overlay.active() && !overlay.opening() && AppState.currentState === "active") {
        void beginOverlay(goal);
      }
    },
  );
  const assistantLiveReady = buttons.some(
    (control) => control.action === "liveStart" && control.enabled,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prepare the service only after the selected voice mode is mounted
  useEffect(() => {
    if (
      !assistantGoal ||
      mode === "write" ||
      !permitted ||
      (floating && assistantGoal !== "live")
    ) {
      return;
    }
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) syncAssistantOverlay(assistantGoal, live.phase, assistantLiveReady);
    });
    return () => {
      cancelled = true;
    };
  }, [assistantGoal, mode, permitted, floating, live.phase, assistantLiveReady]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- route and native lifecycle own active audio
  useEffect(() => {
    disposed.current = false;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") closeOnBackground();
      if (state === "active") onForeground();
    });
    return () => {
      disposed.current = true;
      subscription.remove();
      leaveCurrent();
    };
  }, []);
  return {
    buttons,
    caption,
    liveStartedAtMs: startedAtMs,
    status,
    mode,
    saved:
      savedRecording && delivery === null && !recordingBusy
        ? {
            recording: savedRecording,
            failure: failureText(),
            canSend: permitted && !options.blocked && !dictation.isBusy,
            send: sendSavedRecording,
            remove: () => {
              setFailure(null);
              savedRecordings.remove(savedRecording.id);
            },
            suspendReading: () =>
              controls.getSnapshot()?.suspendForRecording() ?? Promise.resolve(false),
            resumeReading: () => void controls.getSnapshot()?.resumeAfterRecording(),
          }
        : undefined,
    select: (next: VoiceMode) => dispatch({ type: "select", mode: next }),
    canSelect: (next: VoiceMode) => canSelectMode(voiceState, next),
    run: (action: (typeof buttons)[number]["action"]) => dispatch({ type: "control", action }),
    end,
    floating,
    beginOverlay,
    overlayPending,
    overlayError,
    overlayAvailable: androidVoiceOverlay !== null,
  };
}
