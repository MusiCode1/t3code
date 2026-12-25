import { useLocale } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  WS_METHODS,
  type EnvironmentId,
  type ThreadId,
  type VoiceOperationError,
} from "@t3tools/contracts";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { AppState } from "react-native";
import type { MediaStream, RTCPeerConnection } from "react-native-webrtc";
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
import { retryVoiceStop } from "./codexRealtimeVoiceStop";
import {
  parseVoiceCaption,
  updateVoiceCaptions,
  type VoiceCaption,
} from "./codexRealtimeVoiceEvents";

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

// fork(voice-controls) separate-live-timeouts
const offerTimeoutMs = 15_000;
// Older servers can load the thread during voice.start before signaling.
const startTimeoutMs = 100_000;
const iceConnectionTimeoutMs = 15_000;

type Phase =
  | "idle"
  | "microphone"
  | "signaling"
  // fork(voice-controls) live-loading-phase
  | "loading"
  | "connecting"
  | "connected"
  | "stopping"
  | "error";
type Failure = VoiceOperationError["reason"] | "microphone" | "connection" | "provider";
interface Call {
  readonly controller: AbortController;
  readonly releaseScreenWakeLock: () => void;
  peer?: RTCPeerConnection;
  microphone?: MediaStream;
  audio?: ReturnType<typeof acquireAudioSession>;
  readonly callId: string;
  startRequested?: true;
  deadline?: ReturnType<typeof setTimeout>;
  closed: boolean;
  captionSequence: number;
}

const loadWebRtc = () => import("react-native-webrtc");

function waitForIceGathering(peer: RTCPeerConnection, signal: AbortSignal): Promise<void> {
  if (peer.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve, reject) => {
    const clean = () => {
      clearTimeout(timer);
      peer.removeEventListener("icegatheringstatechange", change);
      signal.removeEventListener("abort", abort);
    };
    const abort = () => {
      clean();
      reject(new Error("ICE gathering interrupted"));
    };
    const change = () => {
      if (peer.iceGatheringState === "complete") {
        clean();
        resolve();
      }
    };
    const timer = setTimeout(() => {
      clean();
      // The signaling exchange is non-trickle, so send all candidates gathered so far.
      resolve();
    }, 5_000);
    peer.addEventListener("icegatheringstatechange", change);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

export function useCodexRealtimeVoice(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  // fork(voice-controls) accept-live-overlay-lease
  allowBackground?: () => boolean,
  // fork(voice-controls) accept-live-connected-observer
  onConnected?: () => void,
) {
  // fork(voice-controls) read-live-overlay-lease
  const backgroundAllowed = useEffectEvent(() => allowBackground?.() === true);
  const language = useLocale();
  const canStart = useAtomValue(startVoice.permissionAtom(environmentId));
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
  const [phase, setPhase] = useState<Phase>("idle");
  const [muted, setMuted] = useState(false);
  const [captions, setCaptions] = useState<ReadonlyArray<VoiceCaption>>([]);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [callId, setCallId] = useState<string | null>(null);
  const current = useRef<Call | null>(null);
  const event = useEnvironmentQuery(
    callId === null
      ? null
      : voiceEvents({
          environmentId,
          input: { threadId, callId },
        }),
  );

  const closeLocal = useCallback((call: Call) => {
    if (call.closed) return;
    call.closed = true;
    call.releaseScreenWakeLock();
    clearTimeout(call.deadline);
    call.controller.abort();
    call.peer?.close();
    call.microphone?.release();
    if (call.audio) void releaseAudioSession(call.audio).catch(() => undefined);
  }, []);

  const stop = useCallback(
    async (reason?: Failure) => {
      const call = current.current;
      if (call === null || call.closed) return;
      setPhase("stopping");
      setCallId(null);
      setMuted(false);
      closeLocal(call);
      if (call.startRequested && !(await sendStop(call.callId))) {
        reason = reason ?? "provider";
      }
      if (current.current === call) {
        current.current = null;
        setFailure(reason ?? null);
        setPhase(reason === undefined ? "idle" : "error");
      }
    },
    [closeLocal, sendStop],
  );

  // The effect tears down native audio and a server call on backgrounding or unmount.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- responds to app lifecycle and releases native media
  useEffect(() => {
    const stopOnBackground = AppState.addEventListener("change", (state) => {
      // fork(voice-controls) enforce-live-overlay-lease
      if (state === "background" && !backgroundAllowed()) void stop();
    });
    return () => {
      stopOnBackground.remove();
      const call = current.current;
      current.current = null;
      if (call === null || call.closed) return;
      closeLocal(call);
      if (call.startRequested) {
        void sendStop(call.callId);
      }
    };
  }, [closeLocal, sendStop, stop]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remote terminal event releases the native peer and audio
  useEffect(() => {
    if (event.data?.status === "closed") void stop();
    if (event.data?.status === "error" || event.error !== null) void stop("provider");
  }, [event.data, event.error, stop]);

  const start = async () => {
    if (!canStart || current.current !== null) return;
    const call: Call = {
      controller: new AbortController(),
      releaseScreenWakeLock: keepScreenAwakeWhileForeground(),
      callId: uuidv4(),
      closed: false,
      captionSequence: 0,
    };
    current.current = call;
    setCaptions([]);
    setPhase("microphone");
    setFailure(null);
    let failAt: Failure = "microphone";
    const connect = async () => {
      const webrtc = await loadWebRtc();
      if (call.closed) return;
      call.audio = acquireAudioSession("recording", () => {
        if (!call.closed) void stop();
      });
      if (!isAudioSessionOwner(call.audio)) {
        await stop("microphone");
        return;
      }
      const microphone = await webrtc.mediaDevices.getUserMedia({ audio: true, video: false });
      if (call.closed) {
        microphone.release();
        return;
      }
      call.microphone = microphone;
      failAt = "signaling";
      setPhase("signaling");
      // fork(voice-controls) limit-live-offer
      call.deadline = setTimeout(() => void stop("signaling"), offerTimeoutMs);
      const peer = new webrtc.RTCPeerConnection();
      call.peer = peer;
      for (const track of microphone.getAudioTracks()) peer.addTrack(track, microphone);
      const events = peer.createDataChannel("oai-events");
      const observedShapes = new Set<string>();
      const observeShape = (shape: string) => {
        if (observedShapes.size >= 24 || observedShapes.has(shape)) return;
        observedShapes.add(shape);
        console.info("[t3-codex-live] event shape", shape);
      };
      events.addEventListener("message", ({ data }) => {
        if (call.closed) return;
        const caption = parseVoiceCaption(data, observeShape);
        if (caption === undefined) return;
        const sequence = call.captionSequence++;
        setCaptions((previous) => updateVoiceCaptions(previous, caption, sequence));
      });
      peer.addEventListener("iceconnectionstatechange", () => {
        if (call.closed) return;
        const ice = peer.iceConnectionState;
        if (ice === "connected" || ice === "completed") {
          clearTimeout(call.deadline);
          delete call.deadline;
          setPhase("connected");
          // fork(voice-controls) report-live-connection
          onConnected?.();
        } else if (ice === "disconnected") {
          if (call.deadline === undefined) {
            call.deadline = setTimeout(() => void stop("connection"), iceConnectionTimeoutMs);
          }
          setPhase("connecting");
        } else if (ice === "failed" || ice === "closed") {
          void stop("connection");
        }
      });
      await peer.setLocalDescription(await peer.createOffer({}));
      await waitForIceGathering(peer, call.controller.signal);
      const offer = peer.localDescription?.sdp;
      if (call.closed) return;
      if (!offer) {
        await stop("signaling");
        return;
      }
      // fork(voice-controls) show-live-warmup
      setPhase("loading");
      call.startRequested = true;
      // fork(voice-controls) limit-live-start
      clearTimeout(call.deadline);
      call.deadline = setTimeout(() => void stop("signaling"), startTimeoutMs);
      const result = await sendStart(
        { environmentId, input: { threadId, callId: call.callId, offer, language } },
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
      const { answer } = result.value;
      if (answer === undefined) {
        await stop("signaling");
        return;
      }
      setCallId(call.callId);
      setPhase("connecting");
      call.deadline = setTimeout(() => void stop("connection"), iceConnectionTimeoutMs);
      failAt = "connection";
      await peer.setRemoteDescription(
        new webrtc.RTCSessionDescription({ type: "answer", sdp: answer }),
      );
    };
    await connect().catch(async () => {
      if (!call.closed) await stop(failAt);
    });
  };

  const toggleMute = () => {
    const call = current.current;
    if (call?.closed !== false || call.microphone === undefined) return;
    const tracks = call.microphone.getAudioTracks();
    const nextMuted = tracks.some((track) => track.enabled);
    for (const track of tracks) track.enabled = !nextMuted;
    setMuted(nextMuted);
  };

  return { canStart, phase, failure, muted, captions, start, stop, toggleMute };
}
