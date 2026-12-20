import { useIsFocused, useNavigation } from "@react-navigation/native";
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { voiceInputBlocksSubmission } from "@t3tools/client-runtime/voice-input";
import { useGT } from "gt-react-native";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { AppState, Keyboard } from "react-native";

import { readAloudController } from "../read-aloud/playback";
import { readAloudEnabled } from "../read-aloud/readAloudThreadControls";
import { useReadAloudThreadSession } from "../read-aloud/useReadAloudThreadSession";
import { useCodexRealtimeVoice } from "../threads/useCodexRealtimeVoice";
import { useGlobalVoiceInput } from "../voice-input/VoiceInputProvider";
import { createVoiceInputTarget } from "../voice-input/voiceInputSession";
import { canSelectMode, canSubmitTranscript, type VoiceMode } from "./core/voiceControls";
import {
  androidVoiceOverlay,
  prepareAndroidVoiceOverlay,
  type OverlaySnapshot,
  type VoiceControl,
  type VoiceControlAction,
} from "./io/androidVoiceOverlay";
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
}

export function useThreadVoiceControls(options: ThreadVoiceControlsOptions) {
  const { threadRef } = options;
  const { controls, snapshot: read } = useReadAloudThreadSession(threadRef);
  const gt = useGT();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const [mode, setMode] = useState<VoiceMode>("write");
  const [floating, setFloating] = useState(false);
  const [overlayPending, setOverlayPending] = useState(false);
  const [overlayError, setOverlayError] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendFailed, setSendFailed] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const lease = useRef(false);
  const overlayEpoch = useRef(0);
  const overlayOpening = useRef(false);
  const overlaySettings = useRef(false);
  const disposed = useRef(false);
  const submission = useRef<AbortController | null>(null);
  const dispatching = useRef(false);
  const canBackground = useCallback(() => lease.current, []);
  const live = useCodexRealtimeVoice(threadRef.environmentId, threadRef.threadId, canBackground);
  const dictation = useGlobalVoiceInput();
  const { session } = dictation;
  const owner = JSON.stringify(["voice-controls", threadRef.environmentId, threadRef.threadId]);
  const recordingPhase = dictation.ownerKey === owner ? dictation.state.phase : "idle";
  const recordingBusy = dictation.ownerKey === owner && dictation.isBusy;
  const liveBusy = live.phase !== "idle" && live.phase !== "error";
  const permitted = focused && options.canOperate && options.connected;
  const readEnabled = read !== null && readAloudEnabled(read.state);
  const readReady = read?.state.controller.kind === "active";
  const [preparing, setPreparing] = useState(false);
  const transition = {
    mode,
    liveBusy,
    recordingBusy: recordingBusy || preparing || sending,
    canRead: permitted && options.canRead && read !== null,
    canLive: permitted && options.canLive,
  };
  const cancelRecording = async () => {
    const active = session.getSnapshot();
    submission.current?.abort();
    if (active.ownerKey !== owner) return;
    if (active.state.phase === "recording") {
      await session.controller.interruptRecording({ message: "" });
    } else {
      session.cancel(owner);
    }
  };
  const end = () => {
    void cancelRecording();
    controls.getSnapshot()?.invoke("disable");
    void live.stop();
    const stopOverlay = lease.current || overlayOpening.current;
    overlayEpoch.current++;
    lease.current = false;
    overlayOpening.current = false;
    overlaySettings.current = false;
    if (stopOverlay) void androidVoiceOverlay?.stop().catch(() => undefined);
    if (!disposed.current) {
      setFloating(false);
      setOverlayPending(false);
      setMode("write");
    }
    options.onModeChange("write");
  };
  const endCurrent = useEffectEvent(end);
  const closeOnBackground = useEffectEvent(() => {
    if (lease.current) return;
    if (overlayOpening.current) {
      void cancelRecording();
      void live.stop();
      controls.getSnapshot()?.invoke("disable");
      return;
    }
    end();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loss of route, scope or connection releases native audio
  useEffect(() => {
    if (!permitted) endCurrent();
  }, [permitted]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a new approval or turn invalidates pending microphone submission
  useEffect(() => {
    if (options.blocked && submission.current && !dispatching.current) endCurrent();
  }, [options.blocked]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- display the duration of a connected peer
  useEffect(() => {
    if (live.phase !== "connected") return;
    const started = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [live.phase]);

  const record = async () => {
    if (recordingPhase === "recording") {
      await session.controller.stop();
      return;
    }
    if (!read || !readReady || !permitted || options.blocked || submission.current) return;
    if (voiceInputBlocksSubmission(session.getSnapshot().state)) return;

    const started = threadRef;
    const origin = readVoiceTargetAccess(started);
    if (!origin.connected || !origin.authorized) return;
    const operation = new AbortController();
    submission.current = operation;
    let transcript: string | null = null;
    const isCurrent = () => {
      const access = readVoiceTargetAccess(started);
      return canSubmitTranscript({
        started,
        current: threadRef,
        sameConnection: access.connected && access.connection === origin.connection,
        focused: navigation.isFocused(),
        authorized: access.authorized,
        blocked: options.blocked,
        cancelled: operation.signal.aborted || disposed.current,
      });
    };
    setPreparing(true);
    setSendFailed(false);
    session.setOwnerFocused(owner, true);
    const captureAndSend = async () => {
      if (read.state.playback?.requested) read.invoke("stopCurrent");
      if (!(await read.suspendForRecording()) || !isCurrent()) return;
      const target = createVoiceInputTarget(
        owner,
        () => (isCurrent() ? "" : null),
        (text) => {
          transcript = text.trim();
        },
        { start: 0, end: 0 },
      );
      await session.start({ ...target, allowBackground: canBackground });
      setPreparing(false);
      if (voiceInputBlocksSubmission(session.getSnapshot().state) && !operation.signal.aborted) {
        await new Promise<void>((resolve) => {
          const close = () => {
            unsubscribe();
            operation.signal.removeEventListener("abort", close);
            resolve();
          };
          const unsubscribe = session.subscribe(() => {
            if (!voiceInputBlocksSubmission(session.getSnapshot().state)) close();
          });
          operation.signal.addEventListener("abort", close, { once: true });
        });
      }
      if (!transcript || !isCurrent()) return;
      await read.resumeAfterRecording();
      if (!isCurrent()) return;
      setSending(true);
      dispatching.current = true;
      if (
        !(await sendVoiceTranscript(options.thread, transcript, operation.signal)) &&
        isCurrent()
      ) {
        setSendFailed(true);
      }
    };
    await captureAndSend()
      .catch(() => {
        if (isCurrent()) setSendFailed(true);
      })
      .finally(async () => {
        session.setOwnerFocused(owner, false);
        if (submission.current === operation) submission.current = null;
        dispatching.current = false;
        if (!disposed.current) {
          setPreparing(false);
          setSending(false);
        }
        if (!operation.signal.aborted) await read.resumeAfterRecording();
      });
  };

  const select = (next: VoiceMode) => {
    if (!canSelectMode(transition, next)) return;
    if (next === mode) {
      if (next === "read" && !readEnabled && transition.canRead) read?.invoke("toggle");
      return;
    }
    if (next !== "write") Keyboard.dismiss();
    if (mode === "read") read?.invoke("disable");
    if (next === "read") {
      readAloudController.stop();
      if (!readEnabled) read?.invoke("toggle");
    }
    if (next === "write") end();
    else {
      setMode(next);
      options.onModeChange(next);
    }
  };
  const run = (action: VoiceControlAction) => {
    switch (action) {
      case "liveStart":
        if (
          mode !== "live" ||
          !permitted ||
          options.blocked ||
          voiceInputBlocksSubmission(session.getSnapshot().state)
        )
          return;
        readAloudController.stop();
        setElapsed(0);
        void live.start();
        return;
      case "liveEnd":
        void live.stop();
        return;
      case "mute":
        if (live.phase === "connected") live.toggleMute();
        return;
      case "record":
        if (mode === "read") void record();
        return;
      case "cancelRecording":
        void cancelRecording().then(() => controls.getSnapshot()?.resumeAfterRecording());
        return;
      case "previous":
      case "next":
        read?.invoke(action);
        return;
      case "pause":
        read?.invoke(read.state.playback?.requested ? "pause" : "play");
        return;
      case "stopPlayback":
        read?.invoke("stopCurrent");
    }
  };
  const button = (
    action: VoiceControlAction,
    label: string,
    enabled: boolean,
    size = 56,
    kind?: VoiceControl["kind"],
  ): VoiceControl => ({ action, label, enabled, size, ...(kind ? { kind } : {}) });
  const playback = read?.state.playback;
  const canRecord =
    permitted &&
    readReady &&
    dictation.isAvailable &&
    !options.blocked &&
    !preparing &&
    !sending &&
    !dictation.isBusy;
  const readButtons = [
    button("stopPlayback", gt`Stop reading`, Boolean(playback)),
    button("previous", gt`Previous segment`, playback?.previous === true),
    button(
      "pause",
      playback?.requested ? gt`Pause reading` : gt`Resume reading`,
      Boolean(playback),
    ),
    button("next", gt`Next segment`, playback?.next === true),
    button(
      "record",
      recordingPhase === "recording" ? gt`Send recording` : gt`Start recording`,
      recordingPhase === "recording" || canRecord,
      110,
      "danger",
    ),
    ...(recordingBusy || preparing || sending
      ? [button("cancelRecording", gt`Cancel recording`, true)]
      : []),
  ];
  const liveButtons = liveBusy
    ? [
        button(
          "mute",
          live.muted ? gt`Unmute microphone` : gt`Mute microphone`,
          live.phase === "connected",
          88,
        ),
        button(
          "liveEnd",
          live.phase === "connected" ? gt`Stop voice` : gt`Cancel`,
          live.phase !== "stopping",
          88,
          "danger",
        ),
      ]
    : [
        button(
          "liveStart",
          gt`Start voice`,
          permitted && live.canStart && !options.blocked && !dictation.isBusy,
          88,
          "primary",
        ),
      ];
  const buttons = mode === "read" ? readButtons : mode === "live" ? liveButtons : [];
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
              : !readReady || playback?.waiting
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
    if (!lease.current && !overlayOpening.current) return;
    if (action === "lost" || action === "end") {
      end();
      return;
    }
    if (!lease.current || action === "open") return;
    const control = buttons.find((entry) => entry.action === action);
    if (control?.enabled) run(control.action);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bridge native controls to the active scoped voice session
  useEffect(() => {
    const listener = androidVoiceOverlay?.addListener("onAction", ({ action }) =>
      overlayAction(action),
    );
    return () => listener?.remove();
  }, []);
  const duration =
    live.phase === "connected"
      ? `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`
      : undefined;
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
    ...(duration === undefined ? {} : { duration }),
    panelTitle: mode === "live" ? gt`Codex Live` : gt`Read aloud`,
    collapseLabel: gt`Collapse voice controls`,
    openLabel: gt`Open conversation`,
    endLabel: gt`End voice controls`,
    controls: buttons.map((control) => ({
      ...control,
      glyph: {
        liveStart: "▶",
        liveEnd: "×",
        mute: live.muted ? "◉" : "⊘",
        record: "●",
        cancelRecording: "×",
        previous: "⏮",
        pause: playback?.requested ? "Ⅱ" : "▶",
        next: "⏭",
        stopPlayback: "■",
      }[control.action],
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

  const beginOverlay = async () => {
    if (overlayOpening.current || lease.current || !navigation.isFocused() || mode === "write") {
      return;
    }
    const epoch = ++overlayEpoch.current;
    overlayOpening.current = true;
    setOverlayPending(true);
    setOverlayError(false);
    const openOverlay = async () => {
      const prepared = await prepareAndroidVoiceOverlay();
      if (epoch !== overlayEpoch.current) return;
      if (prepared === "settings") {
        overlaySettings.current = true;
        return;
      }
      if (prepared !== "ready" || !navigation.isFocused() || !androidVoiceOverlay) {
        setOverlayError(true);
        return;
      }
      const started = await androidVoiceOverlay.start(snapshot);
      if (epoch !== overlayEpoch.current) {
        if (started && !lease.current) await androidVoiceOverlay.stop();
        return;
      }
      lease.current = started;
      setFloating(started);
      setOverlayError(!started);
      const currentRead = controls.getSnapshot();
      if (started && mode === "read" && currentRead && !readAloudEnabled(currentRead.state)) {
        currentRead.invoke("toggle");
      }
    };
    await openOverlay()
      .catch(() => {
        if (epoch === overlayEpoch.current) setOverlayError(true);
      })
      .finally(() => {
        if (epoch === overlayEpoch.current) {
          overlayOpening.current = false;
          setOverlayPending(false);
        }
      });
  };
  const onForeground = useEffectEvent(() => {
    const overlay = androidVoiceOverlay;
    if (overlaySettings.current) {
      overlaySettings.current = false;
      void overlay
        ?.canDrawOverlays()
        .then((allowed) => {
          if (disposed.current || !navigation.isFocused()) return;
          if (allowed) void beginOverlay();
          else setOverlayError(true);
        })
        .catch(() => setOverlayError(true));
    }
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
    duration,
    status,
    mode,
    select,
    canSelect: (next: VoiceMode) => canSelectMode(transition, next),
    run,
    end,
    floating,
    beginOverlay,
    overlayPending,
    overlayError,
    overlayAvailable: androidVoiceOverlay !== null,
  };
}
