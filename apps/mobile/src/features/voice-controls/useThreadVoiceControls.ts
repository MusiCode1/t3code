import { useIsFocused, useNavigation } from "@react-navigation/native";
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { voiceInputBlocksSubmission } from "@t3tools/client-runtime/voice-input";
import { useGT } from "gt-react-native";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import { useMessagePlayback } from "./useMessagePlayback";
import { readAloudController } from "../read-aloud/playback";
import { rememberReadingEnvironment } from "../read-aloud/readingEnvironment";
import { readAloudEnabled } from "../read-aloud/readAloudThreadControls";
import { useReadAloudThreadSession } from "../read-aloud/useReadAloudThreadSession";
import { useCodexRealtimeVoice } from "../threads/useCodexRealtimeVoice";
import { useGlobalVoiceInput } from "../voice-input/VoiceInputProvider";
import {
  canOpenVoiceOverlay,
  canSelectMode,
  voiceButtons,
  type VoiceControlIntent,
  type VoiceControlState,
  type VoiceEffect,
  type VoiceEvent,
  type VoiceMode,
} from "./core/voiceControls";
import {
  androidVoiceOverlay,
  liveClockNow,
  prepareAndroidVoiceOverlay,
  type OverlaySnapshot,
} from "./io/androidVoiceOverlay";
import { cancelVoiceInput, captureVoiceInput } from "./io/captureVoiceInput";
import { createVoiceRecording } from "./io/voiceRecording";
import { createVoiceOverlayLease } from "./io/voiceOverlayLease";
import { dispatchVoiceEvent } from "./voiceControlDispatcher";
import { readVoiceTargetAccess, sendVoiceTranscript } from "./io/sendVoiceTranscript";

export interface ThreadVoiceControlsOptions {
  readonly thread: EnvironmentThreadShell;
  readonly threadRef: ScopedThreadRef;
  readonly canOperate: boolean;
  readonly canRead: boolean;
  readonly canLive: boolean;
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
  const navigation = useNavigation();
  const focused = useIsFocused();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- open speech settings on the most recently focused conversation's server
  useEffect(() => {
    if (focused) rememberReadingEnvironment(threadRef.environmentId);
  }, [focused, threadRef.environmentId]);
  const [mode, setMode] = useState<VoiceMode>("write");
  const [floating, setFloating] = useState(false);
  const [overlayPending, setOverlayPending] = useState(false);
  const [overlayError, setOverlayError] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendFailed, setSendFailed] = useState(false);
  const [liveStartedAtMs, setLiveStartedAtMs] = useState<number>();
  const [overlay] = useState(() =>
    createVoiceOverlayLease({
      prepare: prepareAndroidVoiceOverlay,
      start: (snapshot) => androidVoiceOverlay?.start(snapshot) ?? Promise.resolve(false),
      stop: () => androidVoiceOverlay?.stop() ?? Promise.resolve(),
      canDraw: () => androidVoiceOverlay?.canDrawOverlays() ?? Promise.resolve(false),
    }),
  );
  const disposed = useRef(false);
  const [recording] = useState(createVoiceRecording);
  const latestRoute = useRef(options);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- async audio callbacks validate the current route at each I/O boundary
  useLayoutEffect(() => {
    latestRoute.current = options;
  }, [options]);
  const canBackground = useCallback(() => overlay.active(), [overlay]);
  const live = useCodexRealtimeVoice(
    threadRef.environmentId,
    threadRef.threadId,
    canBackground,
    () => {
      const now = liveClockNow();
      setLiveStartedAtMs((startedAtMs) => startedAtMs ?? now);
    },
  );
  const dictation = useGlobalVoiceInput();
  const { session } = dictation;
  const owner = JSON.stringify(["voice-controls", threadRef.environmentId, threadRef.threadId]);
  const recordingPhase = dictation.ownerKey === owner ? dictation.state.phase : "idle";
  const recordingBusy = dictation.ownerKey === owner && dictation.isBusy;
  const liveBusy = live.phase !== "idle" && live.phase !== "error";
  const permitted = focused && options.canOperate && options.connected;
  const message = useMessagePlayback(threadRef);
  const messageReading = message !== undefined;
  const automatic = read !== null && readAloudEnabled(read.state);
  const readEnabled = messageReading || automatic;
  const readReady = read?.state.controller.kind === "active";
  const [preparing, setPreparing] = useState(false);
  const playback = message?.playback ?? read?.state.playback;
  const voiceState: VoiceControlState = {
    mode,
    liveBusy,
    recordingBusy: recordingBusy || preparing || sending,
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
    recordingPreparing: preparing,
    recordingSending: sending,
    canRecord: Boolean((readReady || messageReading) && dictation.isAvailable),
    messageReading,
    readEnabled,
    playback: playback ?? undefined,
    floating,
    overlayOpening: overlayPending,
  };
  const cancelRecording = () => {
    recording.cancel();
    return cancelVoiceInput(session, owner);
  };
  const startRecording = () => {
    const currentRead = controls.getSnapshot();
    if (!currentRead || voiceInputBlocksSubmission(session.getSnapshot().state)) return;
    if (message) message.invoke("stopCurrent");
    void recording.start({
      access() {
        const current = latestRoute.current;
        const access = readVoiceTargetAccess(current.threadRef);
        return {
          target: current.threadRef,
          connection: access.connected && current.connected ? access.connection : null,
          focused: !disposed.current && navigation.isFocused(),
          authorized: current.canOperate && current.canRead && access.authorized,
          blocked: current.blocked,
        };
      },
      playbackRequested: currentRead.state.playback?.requested === true,
      stopCurrent: () => currentRead.invoke("stopCurrent"),
      suspend: message ? () => Promise.resolve(true) : currentRead.suspendForRecording,
      resume: currentRead.resumeAfterRecording,
      capture: (signal, isCurrent) =>
        captureVoiceInput(session, owner, signal, isCurrent, canBackground, () =>
          setPreparing(false),
        ),
      send: (text, signal) => sendVoiceTranscript(latestRoute.current.thread, text, signal),
      started() {
        setPreparing(true);
        setSendFailed(false);
        session.setOwnerFocused(owner, true);
      },
      sending: () => setSending(true),
      failed: () => setSendFailed(true),
      finished() {
        session.setOwnerFocused(owner, false);
        if (!disposed.current) {
          setPreparing(false);
          setSending(false);
        }
      },
    });
  };
  const changeMode = (next: VoiceMode) => {
    if (!disposed.current) setMode(next);
    options.onModeChange(next);
  };
  const stopOverlay = () => {
    overlay.stop();
    if (!disposed.current) {
      setFloating(false);
      setOverlayPending(false);
    }
  };
  const routePlayback = (action: "previous" | "next" | "pause" | "play" | "stopCurrent") => {
    if (message) message.invoke(action);
    else controls.getSnapshot()?.invoke(action);
  };
  const adapters: Record<VoiceEffect, () => void> = {
    dismissKeyboard: options.dismissKeyboard,
    stopManualPlayback: () => readAloudController.stop(),
    enableReading: () => controls.getSnapshot()?.invoke("toggle"),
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
    cancelRecording: () => void cancelRecording(),
    cancelAndResumeRecording: () => {
      const currentRead = controls.getSnapshot();
      void cancelRecording().then(() => currentRead?.resumeAfterRecording());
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
  const end = () => dispatch({ type: "end" });
  const endCurrent = useEffectEvent(end);
  const closeOnBackground = useEffectEvent(() => dispatch({ type: "background" }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loss of route, scope or connection releases native audio
  useEffect(() => {
    if (!permitted) endCurrent();
  }, [permitted]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pending recording cannot outlive a new approval or turn
  useEffect(() => {
    if (options.blocked && recording.active() && !recording.isDispatching()) endCurrent();
  }, [options.blocked, recording]);
  const resumeReading = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- give one player exclusive ownership of the Android audio session
  useLayoutEffect(() => {
    if (mode !== "read" || !permitted) {
      resumeReading.current = false;
      return;
    }
    const current = controls.getSnapshot();
    if (!current) return;
    if (messageReading) {
      resumeReading.current = true;
      if (automatic && readAloudEnabled(current.state)) current.invoke("disable");
    } else if (resumeReading.current && !preparing && !recordingBusy && !sending) {
      resumeReading.current = false;
      if (!readAloudEnabled(current.state)) current.invoke("toggle");
    }
  }, [controls, mode, permitted, messageReading, automatic, preparing, recordingBusy, sending]);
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
  const liveStatus = {
    idle: gt`Codex Live`,
    microphone: gt`Opening microphone`,
    signaling: gt`Waiting for Codex`,
    loading: gt`Loading conversation…`,
    connecting: gt`Connecting voice audio`,
    connected: live.muted ? gt`Microphone muted` : gt`Listening`,
    stopping: gt`Stopping voice`,
    error: {
      microphone: gt`Microphone unavailable`,
      signaling: gt`Voice setup failed`,
      connection: gt`Audio connection failed`,
      provider: gt`Codex voice connection closed`,
      unavailable: gt`Voice is unavailable for this thread`,
      "not-idle": gt`Wait for Codex to finish before starting voice`,
      "not-loaded": gt`Codex could not load this thread. Try starting voice again.`,
      "already-started": gt`A voice call is already open for this thread`,
      "runtime-policy": gt`Codex Live requires Approval required mode in this experiment`,
    }[live.failure ?? "signaling"],
  }[live.phase];
  const readStatus =
    recordingBusy || recordingPhase === "error"
      ? (dictation.state.error ??
        (recordingPhase === "recording" ? gt`Recording` : gt`Transcribing…`))
      : sendFailed
        ? gt`Voice message could not be sent`
        : sending
          ? gt`Sending…`
          : preparing
            ? gt`Opening microphone`
            : !readEnabled
              ? gt`Read aloud is unavailable for this thread`
              : (!messageReading && !readReady) || playback?.waiting
                ? gt`Preparing speech`
                : playback && !playback.requested
                  ? gt`Read aloud paused`
                  : gt`Read aloud`;
  const status = mode === "live" ? liveStatus : readStatus;
  const caption =
    mode === "live"
      ? live.captions.findLast((entry) => !entry.final)?.text
      : mode === "read"
        ? playback?.currentText
        : undefined;
  const overlayAction = useEffectEvent((action: string) => {
    if (!overlay.active() && !overlay.opening()) return;
    if (action === "lost" || action === "end") {
      end();
      return;
    }
    if (!overlay.active() || action === "open") return;
    const control = buttons.find((entry) => entry.action === action);
    if (control) dispatch({ type: "control", action: control.action });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bridge native controls to the active scoped voice session
  useEffect(() => {
    const listener = androidVoiceOverlay?.addListener("onAction", ({ action }) =>
      overlayAction(action),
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
    panelTitle: mode === "live" ? gt`Codex Live` : gt`Read aloud`,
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
      ?.update(JSON.parse(overlaySnapshot) as OverlaySnapshot)
      .catch(() => endCurrent());
  }, [floating, overlaySnapshot]);

  const beginOverlay = () => {
    if (
      !navigation.isFocused() ||
      !canOpenVoiceOverlay({
        ...voiceState,
        floating: overlay.active(),
        overlayOpening: overlay.opening(),
      })
    )
      return;
    return overlay.open({
      snapshot,
      valid: () => {
        const route = latestRoute.current;
        return (
          !disposed.current &&
          navigation.isFocused() &&
          route.threadRef.environmentId === threadRef.environmentId &&
          route.threadRef.threadId === threadRef.threadId &&
          route.canOperate &&
          route.connected
        );
      },
      ready() {
        const currentRead = controls.getSnapshot();
        dispatchVoiceEvent(
          {
            ...voiceState,
            readEnabled:
              messageReading || (currentRead !== null && readAloudEnabled(currentRead.state)),
          },
          { type: "overlayReady" },
          adapters,
        );
      },
      changed(status) {
        setOverlayPending(status === "opening");
        setFloating(status === "active");
        setOverlayError(status === "unavailable");
      },
    });
  };
  const onForeground = useEffectEvent(() => {
    void overlay.settingsResult().then((allowed) => {
      if (allowed === null || disposed.current || !navigation.isFocused()) return;
      if (allowed) void beginOverlay();
      else setOverlayError(true);
    });
  });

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
      endCurrent();
    };
  }, []);
  return {
    buttons,
    caption,
    liveStartedAtMs: startedAtMs,
    status,
    mode,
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
