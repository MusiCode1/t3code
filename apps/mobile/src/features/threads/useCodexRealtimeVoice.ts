import { useLocale } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  WS_METHODS,
  type EnvironmentId,
  type ThreadId,
  VoiceOperationError,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import type { MediaStream, RTCPeerConnection } from "react-native-webrtc";
import { connectionAtomRuntime } from "../../connection/runtime";
import {
  acquireAudioSession,
  isAudioSessionOwner,
  releaseAudioSession,
} from "../../lib/audioSession";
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

const prepareVoice = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "voice:prepare",
  tag: WS_METHODS.voicePrepare,
});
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

// Leave time for the server to return its load error or finish transport teardown.
const loadTimeoutMs = 55_000;
const offerTimeoutMs = 15_000;
// Start may still load the thread (45s) before asking Codex for its answer (35s).
const startTimeoutMs = 100_000;
const iceConnectionTimeoutMs = 15_000;

type Phase =
  | "idle"
  | "microphone"
  | "loading"
  | "signaling"
  | "connecting"
  | "connected"
  | "stopping"
  | "error";
type Failure = VoiceOperationError["reason"] | "microphone" | "connection" | "provider";
interface Call {
  readonly controller: AbortController;
  peer?: RTCPeerConnection;
  microphone?: MediaStream;
  audio?: ReturnType<typeof acquireAudioSession>;
  readonly callId: string;
  serverRequested?: true;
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

const isVoiceOperationError = Schema.is(VoiceOperationError);

export function useCodexRealtimeVoice(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  supportsPrepare = false,
) {
  const language = useLocale();
  const canStart = useAtomValue(startVoice.permissionAtom(environmentId));
  const options = { reportFailure: false, reportDefect: false };
  const sendPrepare = useAtomCommand(prepareVoice, options);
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
      if (call.serverRequested && !(await sendStop(call.callId))) {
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
      if (state === "background") void stop();
    });
    return () => {
      stopOnBackground.remove();
      const call = current.current;
      current.current = null;
      if (call === null || call.closed) return;
      closeLocal(call);
      if (call.serverRequested) {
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
      const target = { threadId, callId: call.callId };
      const requestOptions = { signal: call.controller.signal };
      if (supportsPrepare) {
        failAt = "not-loaded";
        setPhase("loading");
        call.serverRequested = true;
        call.deadline = setTimeout(() => void stop("not-loaded"), loadTimeoutMs);
        const result = await sendPrepare({ environmentId, input: target }, requestOptions);
        if (call.closed) return;
        clearTimeout(call.deadline);
        if (result._tag === "Failure") {
          const error = squashAtomCommandFailure(result);
          await stop(isVoiceOperationError(error) ? error.reason : failAt);
          return;
        }
      }
      failAt = "signaling";
      setPhase("signaling");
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
      call.serverRequested = true;
      clearTimeout(call.deadline);
      call.deadline = setTimeout(() => void stop("signaling"), startTimeoutMs);
      const result = await sendStart(
        { environmentId, input: { ...target, offer, language } },
        requestOptions,
      );
      if (call.closed) return;
      clearTimeout(call.deadline);
      if (result._tag === "Failure") {
        const error = squashAtomCommandFailure(result);
        await stop(isVoiceOperationError(error) ? error.reason : failAt);
        return;
      }
      setCallId(call.callId);
      setPhase("connecting");
      call.deadline = setTimeout(() => void stop("connection"), iceConnectionTimeoutMs);
      failAt = "connection";
      await peer.setRemoteDescription(
        new webrtc.RTCSessionDescription({ type: "answer", sdp: result.value.answer }),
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
