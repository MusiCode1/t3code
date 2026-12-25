import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import { useLocale } from "gt-react-native";
import { useCallback, useEffect, useEffectEvent, useReducer, useRef, useState } from "react";
import { AppState } from "react-native";

import { connectionAtomRuntime } from "../../connection/runtime";
import {
  acquireAudioSession,
  isAudioSessionOwner,
  releaseAudioSession,
} from "../../lib/audioSession";
import { keepScreenAwakeWhileForeground } from "../../lib/keepScreenAwake";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { retryVoiceStop } from "../threads/codexRealtimeVoiceStop";
import type { VoiceCaption } from "../threads/codexRealtimeVoiceEvents";
import {
  initialPcmVoiceState,
  reducePcmVoice,
  type PcmVoiceFailure,
} from "./core/pcmRealtimeVoice";
import {
  androidPcmVoice,
  ensureMicrophonePermission,
  resolveVoiceAudioUrl,
} from "./io/androidPcmVoice";

const startVoice = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "voice:start",
  tag: WS_METHODS.voiceStart,
});
const stopVoice = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "voice:stop",
  tag: WS_METHODS.voiceStop,
});
const voiceEvents = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "voice:events",
  tag: WS_METHODS.voiceSubscribe,
  completeWhen: (event) => event.status !== "started",
  idleTtlMs: 0,
});

const START_TIMEOUT_MS = 35_000;
const CONNECT_TIMEOUT_MS = 15_000;
const EMPTY_CAPTIONS: ReadonlyArray<VoiceCaption> = [];

interface ActiveCall {
  readonly callId: string;
  readonly controller: AbortController;
  readonly releaseScreenWakeLock: () => void;
  audio?: ReturnType<typeof acquireAudioSession>;
  startRequested?: true;
  deadline?: ReturnType<typeof setTimeout>;
  closed: boolean;
}

export function usePcmRealtimeVoice(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  allowBackground?: () => boolean,
  onConnected?: () => void,
) {
  const backgroundAllowed = useEffectEvent(() => allowBackground?.() === true);
  const reportConnected = useEffectEvent(() => onConnected?.());
  const language = useLocale();
  const canStart =
    useAtomValue(startVoice.permissionAtom(environmentId)) && androidPcmVoice.available;
  const options = { reportFailure: false, reportDefect: false };
  const sendStart = useAtomCommand(startVoice, options);
  const sendStop = useCallback(
    (callId: string) =>
      retryVoiceStop(async (signal) => {
        const result = await runAtomCommand(
          appAtomRegistry,
          stopVoice,
          { environmentId, input: { threadId, callId } },
          { reportFailure: false, reportDefect: false, signal },
        );
        return result._tag === "Success";
      }),
    [environmentId, threadId],
  );

  const [state, dispatch] = useReducer(reducePcmVoice, initialPcmVoiceState);
  const [callId, setCallId] = useState<string | null>(null);
  const current = useRef<ActiveCall | null>(null);
  const event = useEnvironmentQuery(
    callId === null
      ? null
      : voiceEvents({
          environmentId,
          input: { threadId, callId },
        }),
  );

  const closeLocal = useCallback((call: ActiveCall) => {
    if (call.closed) return;
    call.closed = true;
    call.releaseScreenWakeLock();
    clearTimeout(call.deadline);
    call.controller.abort();
    void androidPcmVoice.stop(call.callId).catch(() => undefined);
    if (call.audio) void releaseAudioSession(call.audio).catch(() => undefined);
  }, []);

  const stop = useCallback(
    async (reason?: PcmVoiceFailure) => {
      const call = current.current;
      if (call === null || call.closed) return;
      dispatch({ type: "stopping" });
      setCallId(null);
      closeLocal(call);
      if (call.startRequested && !(await sendStop(call.callId))) {
        reason = reason ?? "provider";
      }
      if (current.current === call) {
        current.current = null;
        dispatch({ type: "stopped", failure: reason });
      }
    },
    [closeLocal, sendStop],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- native PCM engine pushes connection and termination events
  useEffect(() => {
    const subscription = androidPcmVoice.addStateListener((nativeEvent) => {
      const call = current.current;
      if (call === null || call.closed || call.callId !== nativeEvent.callId) return;
      if (nativeEvent.state === "connected") {
        clearTimeout(call.deadline);
        delete call.deadline;
        dispatch({ type: "connected" });
        reportConnected();
      } else if (nativeEvent.state === "closed") {
        void stop();
      } else {
        void stop("connection");
      }
    });
    return () => subscription?.remove();
  }, [stop]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- responds to app lifecycle and releases native audio
  useEffect(() => {
    const stopOnBackground = AppState.addEventListener("change", (next) => {
      if (next === "background" && !backgroundAllowed()) void stop();
    });
    return () => {
      stopOnBackground.remove();
      const call = current.current;
      current.current = null;
      if (call === null || call.closed) return;
      closeLocal(call);
      if (call.startRequested) void sendStop(call.callId);
    };
  }, [closeLocal, sendStop, stop]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remote terminal event releases native audio
  useEffect(() => {
    if (event.data?.status === "closed") void stop();
    if (event.data?.status === "error" || event.error !== null) void stop("provider");
  }, [event.data, event.error, stop]);

  const start = async () => {
    if (!canStart || current.current !== null) return;
    const call: ActiveCall = {
      callId: uuidv4(),
      controller: new AbortController(),
      releaseScreenWakeLock: keepScreenAwakeWhileForeground(),
      closed: false,
    };
    current.current = call;
    dispatch({ type: "start" });
    let failAt: PcmVoiceFailure = "microphone";
    const connect = async () => {
      const granted = await ensureMicrophonePermission();
      if (call.closed) return;
      if (!granted) {
        await stop("microphone");
        return;
      }
      call.audio = acquireAudioSession("recording", () => {
        if (!call.closed) void stop();
      });
      if (!isAudioSessionOwner(call.audio)) {
        await stop("microphone");
        return;
      }

      failAt = "signaling";
      dispatch({ type: "loading" });
      call.startRequested = true;
      call.deadline = setTimeout(() => void stop("signaling"), START_TIMEOUT_MS);
      const result = await sendStart(
        { environmentId, input: { threadId, callId: call.callId, language } },
        { signal: call.controller.signal },
      );
      if (call.closed) return;
      clearTimeout(call.deadline);
      if (result._tag === "Failure") {
        const cause = result.cause.reasons.find((reason) => reason._tag === "Fail");
        const error = cause?.error;
        if (error?._tag === "VoiceOperationError") failAt = error.reason;
        await stop(failAt);
        return;
      }

      setCallId(call.callId);
      dispatch({ type: "connecting" });
      failAt = "connection";
      call.deadline = setTimeout(() => void stop("connection"), CONNECT_TIMEOUT_MS);
      const audioUrl = await resolveVoiceAudioUrl(
        environmentId,
        { threadId, callId: call.callId },
        call.controller.signal,
      );
      if (call.closed) return;
      if (audioUrl === null) {
        await stop("connection");
        return;
      }
      const started = await androidPcmVoice.start(call.callId, audioUrl);
      if (!started && !call.closed) {
        await stop("connection");
      }
    };
    await connect().catch(async () => {
      if (!call.closed) await stop(failAt);
    });
  };

  const toggleMute = () => {
    const call = current.current;
    if (call?.closed !== false) return;
    const nextMuted = !state.muted;
    dispatch({ type: "toggleMute" });
    void androidPcmVoice.setMuted(call.callId, nextMuted).catch(() => undefined);
  };

  return {
    canStart,
    phase: state.phase,
    failure: state.failure,
    muted: state.muted,
    captions: EMPTY_CAPTIONS,
    start,
    stop,
    toggleMute,
  };
}
