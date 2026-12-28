import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useEffectEvent, useReducer } from "react";
import type { VoiceCaption } from "../threads/codexRealtimeVoiceEvents";
import {
  initialPcmVoiceState,
  reducePcmVoice,
} from "@t3tools/client-runtime/voice-controls/pcmRealtimeVoice";
import type { VoiceCallFailure } from "@t3tools/client-runtime/voice-controls/voiceCall";
import { createVoiceCall, useVoiceCallSession, type VoiceCall } from "./useVoiceCallSession";
import {
  androidPcmVoice,
  ensureMicrophonePermission,
  resolveVoiceAudioUrl,
} from "./io/androidPcmVoice";

const START_TIMEOUT_MS = 35_000;
const CONNECT_TIMEOUT_MS = 15_000;
const EMPTY_CAPTIONS: ReadonlyArray<VoiceCaption> = [];

function closePcmVoice(call: VoiceCall) {
  void androidPcmVoice.stop(call.callId).catch(() => undefined);
}

export function usePcmRealtimeVoice(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  allowBackground?: () => boolean,
  onConnected?: () => void,
) {
  const reportConnected = useEffectEvent(() => onConnected?.());
  const [state, dispatch] = useReducer(reducePcmVoice, initialPcmVoiceState);
  const {
    canStart: allowed,
    begin,
    getCall,
    acquireMicrophone,
    startOnServer,
    stop,
  } = useVoiceCallSession(environmentId, threadId, allowBackground, closePcmVoice, dispatch);
  const canStart = allowed && androidPcmVoice.available;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- native PCM engine pushes connection and termination events
  useEffect(() => {
    const subscription = androidPcmVoice.addStateListener((nativeEvent) => {
      const call = getCall();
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
  }, [getCall, stop]);

  const start = async () => {
    if (!androidPcmVoice.available) return;
    const call = begin(createVoiceCall);
    if (!call) return;
    dispatch({ type: "start" });
    let failAt: VoiceCallFailure = "microphone";
    const connect = async () => {
      const granted = await ensureMicrophonePermission();
      if (call.closed) return;
      if (!granted || !acquireMicrophone(call)) {
        await stop("microphone");
        return;
      }

      failAt = "signaling";
      dispatch({ type: "loading" });
      const result = await startOnServer(call, START_TIMEOUT_MS);
      if (!result || call.closed) return;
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
    const call = getCall();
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
