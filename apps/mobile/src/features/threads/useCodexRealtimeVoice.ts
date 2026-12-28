import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useCallback, useState } from "react";
import type { MediaStream, RTCPeerConnection } from "react-native-webrtc";
import {
  parseVoiceCaption,
  updateVoiceCaptions,
  type VoiceCaption,
} from "./codexRealtimeVoiceEvents";
// fork(realtime-voice) shared-call-session
import type { VoiceCallEnd } from "../voice-controls/core/voiceCall";
import type { VoiceCallFailure } from "../voice-controls/core/voiceCall";
import { createVoiceCall, useVoiceCallSession } from "../voice-controls/useVoiceCallSession";
import type { VoiceCall } from "../voice-controls/useVoiceCallSession";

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
interface Call extends VoiceCall {
  peer?: RTCPeerConnection;
  microphone?: MediaStream;
  captionSequence: number;
}

function closeWebRtc(call: Call) {
  call.peer?.close();
  call.microphone?.release();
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
  const [phase, setPhase] = useState<Phase>("idle");
  const [muted, setMuted] = useState(false);
  const [captions, setCaptions] = useState<ReadonlyArray<VoiceCaption>>([]);
  const [failure, setFailure] = useState<VoiceCallFailure | null>(null);
  const onEnd = useCallback((event: VoiceCallEnd) => {
    setMuted(false);
    if (event.type === "stopping") {
      setPhase("stopping");
      return;
    }
    setFailure(event.failure ?? null);
    setPhase(event.failure === undefined ? "idle" : "error");
  }, []);
  const { canStart, begin, getCall, acquireMicrophone, startOnServer, stop } = useVoiceCallSession(
    environmentId,
    threadId,
    allowBackground,
    closeWebRtc,
    onEnd,
  );

  const start = async () => {
    const call = begin(() => ({ ...createVoiceCall(), captionSequence: 0 }));
    if (!call) return;
    setCaptions([]);
    setPhase("microphone");
    setFailure(null);
    let failAt: VoiceCallFailure = "microphone";
    const connect = async () => {
      const webrtc = await loadWebRtc();
      if (call.closed) return;
      if (!acquireMicrophone(call)) {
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
      // fork(voice-controls) limit-live-start
      const result = await startOnServer(call, startTimeoutMs, offer);
      if (!result || call.closed) return;
      const { answer } = result;
      if (answer === undefined) {
        await stop("signaling");
        return;
      }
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
    const call = getCall();
    if (call?.closed !== false || call.microphone === undefined) return;
    const tracks = call.microphone.getAudioTracks();
    const nextMuted = tracks.some((track) => track.enabled);
    for (const track of tracks) track.enabled = !nextMuted;
    setMuted(nextMuted);
  };

  return { canStart, phase, failure, muted, captions, start, stop, toggleMute };
}
