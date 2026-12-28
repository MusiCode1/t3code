// oxlint-disable t3code/no-mock-soup-in-tests -- The existing hook test supplies React Native, WebRTC and its transport in a DOM runtime.
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { useCodexRealtimeVoice } from "./useCodexRealtimeVoice";
// fork(realtime-voice) pcm-session-test
import { usePcmRealtimeVoice } from "../voice-controls/usePcmRealtimeVoice";
import type { NativePcmVoiceStateEvent } from "../voice-controls/io/androidPcmVoice";

const native = vi.hoisted(() => ({
  getUserMedia: vi.fn(),
  createOffer: vi.fn(),
  startRpc: vi.fn(),
  stopRpc: vi.fn(),
  keepScreenAwake: vi.fn(() => () => {}),
  pcmStart: vi.fn(async () => true),
  pcmStop: vi.fn(async () => {}),
  pcmMute: vi.fn(async () => {}),
  pcmEvent: undefined as undefined | ((event: NativePcmVoiceStateEvent) => void),
  appState: undefined as undefined | ((state: string) => void),
}));

vi.mock("react-native", () => ({
  AppState: {
    addEventListener: (_: string, callback: (state: string) => void) => {
      native.appState = callback;
      return {
        remove: () => {
          native.appState = undefined;
        },
      };
    },
  },
}));
vi.mock("react-native-webrtc", () => ({
  mediaDevices: { getUserMedia: native.getUserMedia },
  RTCPeerConnection: class {
    iceGatheringState = "complete";
    addTrack() {}
    createDataChannel() {
      return new EventTarget();
    }
    addEventListener() {}
    createOffer = native.createOffer;
    localDescription: { sdp: string } | undefined;
    async setLocalDescription(offer: { sdp: string }) {
      this.localDescription = offer;
    }
    close() {}
  },
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  createEnvironmentRpcCommand: () => ({ permissionAtom: () => null }),
  createEnvironmentRpcSubscriptionAtomFamily: () => () => null,
  runAtomCommand: native.stopRpc,
}));
vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: null }));
vi.mock("../../lib/audioSession", () => ({
  acquireAudioSession: () => ({}),
  isAudioSessionOwner: () => true,
  releaseAudioSession: async () => {},
}));
vi.mock("../../lib/keepScreenAwake", () => ({
  keepScreenAwakeWhileForeground: native.keepScreenAwake,
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "call-id" }));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: null }));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({ data: null, error: null }) }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => native.startRpc }));

vi.mock("../voice-controls/io/androidPcmVoice", () => ({
  androidPcmVoice: {
    available: true,
    start: native.pcmStart,
    stop: native.pcmStop,
    setMuted: native.pcmMute,
    addStateListener: (listener: (event: NativePcmVoiceStateEvent) => void) => {
      native.pcmEvent = listener;
      return {
        remove: () => {
          native.pcmEvent = undefined;
        },
      };
    },
  },
  ensureMicrophonePermission: async () => true,
  resolveVoiceAudioUrl: async () => "wss://server.test/ws/voice-call",
}));

function mountVoice(
  allowBackground?: () => boolean,
  useVoice: typeof useCodexRealtimeVoice = useCodexRealtimeVoice,
) {
  const root = createRoot(document.createElement("div"));
  let voice: ReturnType<typeof useCodexRealtimeVoice>;
  function Probe() {
    const current = useVoice(EnvironmentId.make("env"), ThreadId.make("thread"), allowBackground);
    useLayoutEffect(() => {
      voice = current;
    });
    return null;
  }
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  return {
    get voice() {
      return voice!;
    },
    mount: () => act(async () => root.render(<Probe />)),
    async unmount() {
      try {
        await act(async () => root.unmount());
      } finally {
        vi.unstubAllGlobals();
      }
    },
  };
}

it.each(["pending permission", "attached to the peer"])(
  "releases the native stream exactly once when stopping with the microphone %s",
  async (state) => {
    const captureRequested = Promise.withResolvers<void>();
    const capture = Promise.withResolvers<{ release: () => void; getAudioTracks: () => [] }>();
    const offerRequested = Promise.withResolvers<void>();
    const offer = Promise.withResolvers<{ type: string }>();
    const release = vi.fn();
    const releaseScreenWakeLock = vi.fn();
    native.keepScreenAwake.mockReturnValueOnce(releaseScreenWakeLock);
    native.getUserMedia.mockImplementation(() => {
      captureRequested.resolve();
      return capture.promise;
    });
    native.createOffer.mockImplementation(() => {
      offerRequested.resolve();
      return offer.promise;
    });

    const client = mountVoice();
    try {
      await client.mount();
      let started: Promise<void>;
      await act(async () => {
        started = client.voice.start();
        await captureRequested.promise;
      });
      const microphone = { release, getAudioTracks: () => [] as [], getTracks: () => [] };
      if (state === "attached to the peer") {
        await act(async () => {
          capture.resolve(microphone);
          await offerRequested.promise;
        });
      }
      await act(async () => {
        await client.voice.stop();
        capture.resolve(microphone);
        offer.resolve({ type: "offer" });
        await started!;
      });
      expect(release).toHaveBeenCalledOnce();
    } finally {
      await client.unmount();
    }
    expect(release).toHaveBeenCalledOnce();
    expect(releaseScreenWakeLock).toHaveBeenCalledOnce();
  },
);

it("stops by the original call ID while the start reply is still missing", async () => {
  const startRequested = Promise.withResolvers<void>();
  const release = vi.fn();
  native.getUserMedia.mockResolvedValue({ release, getAudioTracks: () => [] });
  native.createOffer.mockResolvedValue({ sdp: "test-offer" });
  native.startRpc.mockImplementation((_request: unknown, { signal }: { signal: AbortSignal }) => {
    startRequested.resolve();
    return new Promise((resolve) =>
      signal.addEventListener("abort", () => resolve({ _tag: "Failure" }), { once: true }),
    );
  });
  native.stopRpc.mockResolvedValue({ _tag: "Success" });

  const client = mountVoice();
  try {
    await client.mount();
    let started: Promise<void>;
    await act(async () => {
      started = client.voice.start();
      await startRequested.promise;
    });
    await act(async () => {
      await client.voice.stop();
      await started!;
    });
    expect(native.startRpc.mock.lastCall?.[0].input.callId).toBe("call-id");
    expect(native.stopRpc.mock.lastCall?.[2].input.callId).toBe("call-id");
    expect(release).toHaveBeenCalledOnce();
  } finally {
    await client.unmount();
  }
});

it.each([false, true])("background retains capture only with a lease: %s", async (lease) => {
  const captureRequested = Promise.withResolvers<void>();
  const capture = Promise.withResolvers<{ release: () => void; getAudioTracks: () => [] }>();
  const release = vi.fn();
  native.getUserMedia.mockImplementation(() => {
    captureRequested.resolve();
    return capture.promise;
  });
  native.createOffer.mockReturnValue(new Promise(() => {}));
  const client = mountVoice(() => lease);
  try {
    await client.mount();
    await act(async () => {
      void client.voice.start();
      await captureRequested.promise;
    });
    await act(async () => {
      native.appState?.("background");
    });
    expect(client.voice.phase).toBe(lease ? "microphone" : "idle");
    await act(async () => {
      await client.voice.stop();
      capture.resolve({ release, getAudioTracks: () => [] });
    });
    expect(release).toHaveBeenCalledOnce();
  } finally {
    await client.unmount();
  }
});

it("keeps a PCM call in the floating window and releases both ends exactly once", async () => {
  native.startRpc.mockResolvedValueOnce({ _tag: "Success", value: { callId: "call-id" } });
  native.stopRpc.mockClear().mockResolvedValue({ _tag: "Success" });
  const client = mountVoice(() => true, usePcmRealtimeVoice);
  try {
    await client.mount();
    await act(async () => {
      await client.voice.start();
    });
    expect(native.startRpc.mock.lastCall?.[0].input).not.toHaveProperty("offer");
    expect(native.pcmStart).toHaveBeenCalledWith("call-id", "wss://server.test/ws/voice-call");
    expect(client.voice.phase).toBe("connecting");
    await act(async () => {
      native.pcmEvent?.({ callId: "old-call", state: "error" });
      native.pcmEvent?.({ callId: "call-id", state: "connected" });
      native.appState?.("background");
    });
    expect(client.voice.phase).toBe("connected");
    await act(async () => client.voice.toggleMute());
    expect(client.voice.muted).toBe(true);
    expect(native.pcmMute).toHaveBeenCalledWith("call-id", true);
    await act(async () => {
      await client.voice.stop();
    });
    expect(client.voice.phase).toBe("idle");
    expect(client.voice.muted).toBe(false);
  } finally {
    await client.unmount();
  }
  expect(native.pcmStop).toHaveBeenCalledExactlyOnceWith("call-id");
  expect(native.stopRpc).toHaveBeenCalledOnce();
  expect(native.stopRpc.mock.lastCall?.[2].input.callId).toBe("call-id");
  expect(native.pcmEvent).toBeUndefined();
});
