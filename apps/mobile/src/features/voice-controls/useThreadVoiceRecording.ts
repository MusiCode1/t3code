import { voiceInputBlocksSubmission } from "@t3tools/client-runtime/voice-input";
import { useGT } from "gt-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { uuidv4 } from "../../lib/uuid";
import { type ExternalLaunch } from "./assistant/androidAssistant";
import { readingHold } from "./assistant/readingHold";
import type { useMessagePlayback } from "./useMessagePlayback";
import type { useReadAloudThreadSession } from "../read-aloud/useReadAloudThreadSession";
import type { useGlobalVoiceInput } from "../voice-input/VoiceInputProvider";
import {
  type VoiceMode,
  resolveVoiceDispatchMode,
} from "@t3tools/client-runtime/voice-controls/voiceControls";
import { androidVoiceOverlay, liveClockNow, microphoneGranted } from "./io/androidVoiceOverlay";
import { cancelVoiceInput, captureVoiceInput, saveVoiceInput } from "./io/captureVoiceInput";
import { recordingService, requestRecordingNotification } from "./io/recordingService";
import { assistantRecovery, savedRecordings, useSavedRecording } from "./io/savedRecordingStore";
import { transcribeRecording } from "./io/transcribeRecording";
import {
  createVoiceRecording,
  type DeliveryPorts,
  type RecordingFailure,
} from "@t3tools/client-runtime/voice-controls/voiceRecording";
import { readVoiceTargetAccess, sendVoiceTranscript } from "./io/sendVoiceTranscript";
import type { PhoneAssistantContext } from "@t3tools/contracts/composerContext";
import { scheduleAndroidBackgroundDelay } from "../../lib/androidBackgroundDelay";
import { playButtonCue, reserveRecordingFocus } from "./io/androidMediaButtons";
import { TRANSIENT_MIN_DISPLAY_MS } from "@t3tools/client-runtime/voice-controls/voiceState";
import { playSavedRecording } from "./io/playSavedRecording";

import type { ThreadVoiceControlsOptions } from "./threadVoiceControlsOptions";

interface RecordingContext {
  readonly options: ThreadVoiceControlsOptions;
  readonly currentRoute: () => ThreadVoiceControlsOptions;
  readonly isFocused: () => boolean;
  readonly isDisposed: () => boolean;
  readonly controls: ReturnType<typeof useReadAloudThreadSession>["controls"];
  readonly message: ReturnType<typeof useMessagePlayback>;
  readonly mode: VoiceMode;
  readonly automatic: boolean;
  readonly permitted: boolean;
  readonly sendingText: boolean;
  readonly buttonQuiet: number;
  readonly dictation: ReturnType<typeof useGlobalVoiceInput>;
  readonly canBackground: () => boolean;
  readonly origin: (external: ExternalLaunch | undefined) => PhoneAssistantContext | undefined;
  readonly onExternalStart: (external: ExternalLaunch) => void;
}

export function useThreadVoiceRecording({
  options,
  currentRoute,
  isFocused,
  isDisposed,
  controls,
  message,
  mode,
  automatic,
  permitted,
  sendingText,
  buttonQuiet,
  dictation,
  canBackground,
  origin: getOrigin,
  onExternalStart,
}: RecordingContext) {
  const gt = useGT();
  const { threadRef } = options;
  const { session } = dictation;
  const [recordingStartedAtMs, setRecordingStartedAtMs] = useState<number>();
  const [sentAtMs, setSentAtMs] = useState<number>();
  const [lastSentTranscript, setLastSentTranscript] = useState<string>();
  const [heldDelivery, setHeldDelivery] = useState<"transcribing" | "sending" | null>(null);
  const heldDeliveryUntilRef = useRef(0);
  const cancelHeldDeliveryDelay = useRef<(() => void) | null>(null);
  const [delivery, setDelivery] = useState<"opening" | "transcribing" | "sending" | null>(null);
  const [failure, setFailure] = useState<RecordingFailure | null>(null);
  const [lockedRecording, setLockedRecording] = useState(true);
  const savedRecording = useSavedRecording(threadRef);
  const [savedPlaying, setSavedPlaying] = useState(false);
  const [savedPlaybackProgress, setSavedPlaybackProgress] = useState(1);
  const stopSavedPlayerRef = useRef<(() => void) | null>(null);
  const [recording] = useState(createVoiceRecording);
  const owner = JSON.stringify(["voice-controls", threadRef.environmentId, threadRef.threadId]);
  const [buttonCapture, setNativeCapture] = useState(false);
  const nativeCapture = buttonCapture || options.assistantRecording === true;
  const nativeTake = useRef<{ id: string; discard: boolean } | null>(null);
  const recordingPhase: typeof dictation.state.phase = nativeCapture
    ? "recording"
    : dictation.ownerKey === owner
      ? dictation.state.phase
      : "idle";
  const recordingBusy = nativeCapture || (dictation.ownerKey === owner && dictation.isBusy);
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
      if (isDisposed()) return;
      const ended = () => {
        stopSavedPlayerRef.current = null;
        void controls.getSnapshot()?.resumeAfterRecording();
        if (!isDisposed()) {
          setSavedPlaying(false);
          setSavedPlaybackProgress(1);
        }
      };
      stopSavedPlayerRef.current = playSavedRecording(savedRecording.uri, ended, (progress) => {
        if (!isDisposed()) setSavedPlaybackProgress(progress);
      });
    });
  };

  const deliveryPorts = (): DeliveryPorts => {
    const currentRead = controls.getSnapshot();
    return {
      access() {
        const current = currentRoute();
        const access = readVoiceTargetAccess(current.threadRef);
        return {
          target: current.threadRef,
          connected: access.connected && current.connected && access.connection !== null,
          focused: !isDisposed() && isFocused(),
          authorized: current.canOperate && access.authorized,
          blocked: current.blocked,
        };
      },
      resume: () => currentRead?.resumeAfterRecording() ?? Promise.resolve(),
      async transcribe(id, signal) {
        const recording = savedRecordings.get(id);
        if (!recording) return "";
        if (recording.transcript) {
          if (!isDisposed()) setLastSentTranscript(recording.transcript);
          return recording.transcript;
        }
        const transcript = await transcribeRecording(recording.uri, signal);
        if (transcript) {
          savedRecordings.setTranscript(id, transcript);
          if (!isDisposed()) setLastSentTranscript(transcript);
        }
        return transcript;
      },
      async send(id, text, signal) {
        const recording = savedRecordings.get(id);
        if (!recording) return false;
        if (!isDisposed()) {
          setLastSentTranscript(text);
          setSentAtMs(liveClockNow());
        }
        const current = currentRoute();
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
        if (isDisposed()) return;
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
        if (!isDisposed()) {
          setHeldDelivery(null);
          setFailure(reason);
        }
      },
      finished() {
        session.setOwnerFocused(owner, false);
        if (isDisposed()) return;
        setDelivery(null);
        setRecordingStartedAtMs(undefined);
        const remaining = heldDeliveryUntilRef.current - Date.now();
        if (remaining <= 0) {
          setHeldDelivery(null);
          return;
        }
        const releaseHold = () => {
          cancelHeldDeliveryDelay.current = null;
          if (!isDisposed()) setHeldDelivery(null);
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
      assistant: getOrigin(external),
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
          if (!external.valid() || !currentRoute().connected || !isFocused()) {
            external.finish(false);
            return;
          }
          onExternalStart(external);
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
            if (!isDisposed() && !signal.aborted) setLockedRecording(started);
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
    const origin = getOrigin(external);
    const surfaceId = external?.surfaceId;
    const useNative = !!surfaceId || (!external && buttonQuiet > 0 && !!androidVoiceOverlay);
    setLockedRecording(true);
    void recording
      .start({
        ...deliveryPorts(),
        reserveFocus: () => (useNative ? () => {} : reserveRecordingFocus(handsFree)),
        // Playback was already stopped when Android opened the microphone.
        playbackRequested:
          !readingHold.owns(surfaceId, threadRef) &&
          Boolean(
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
          if (await readingHold.adopt(surfaceId, threadRef)) return true;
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
                !currentRoute().connected ||
                !isFocused()
              )
                return null;
              onExternalStart(external);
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
              interrupted: signal.aborted || holdNative.current || isDisposed(),
            };
          }
          return external && (!external.valid() || !currentRoute().connected || !isFocused())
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

  return {
    nativeCapture,
    recordingPhase,
    recordingBusy,
    delivery,
    failure,
    heldDelivery,
    savedRecording,
    savedPlaying,
    savedPlaybackProgress,
    lockedRecording,
    lastSentTranscript,
    sentAtMs,
    recordingStartedAtMs,
    canSendFollowUp,
    noteTextSent(text: string) {
      setLastSentTranscript(text);
      setSentAtMs(liveClockNow());
    },
    cancelHeldDeliveryDelay,
    phase: recording.phase,
    abort() {
      recording.cancel();
      void cancelVoiceInput(session, owner);
    },
    toggleSavedPlayback,
    stopSavedPlayback,
    sendSavedRecording,
    removeSavedRecording,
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
  };
}
