// oxlint-disable t3code/no-mock-soup-in-tests -- The existing hook test supplies React Native, WebRTC and its transport in a DOM runtime.
import { EnvironmentId, ThreadId, WS_METHODS } from "@t3tools/contracts";
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { useCodexRealtimeVoice } from "./useCodexRealtimeVoice";

const native = vi.hoisted(() => ({
  getUserMedia: vi.fn(),
  createOffer: vi.fn(),
  prepareRpc: vi.fn(),
  startRpc: vi.fn(),
  stopRpc: vi.fn(),
}));

vi.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) },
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
  createEnvironmentRpcCommand: (_runtime: unknown, { tag }: { tag: string }) => ({
    permissionAtom: () => null,
    tag,
  }),
  createEnvironmentRpcSubscriptionAtomFamily: () => () => null,
  runAtomCommand: native.stopRpc,
}));
vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: null }));
vi.mock("../../lib/audioSession", () => ({
  acquireAudioSession: () => ({}),
  isAudioSessionOwner: () => true,
  releaseAudioSession: async () => {},
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "call-id" }));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: null }));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({ data: null, error: null }) }));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: ({ tag }: { tag: string }) =>
    tag === WS_METHODS.voicePrepare ? native.prepareRpc : native.startRpc,
}));

function mountVoice(supportsPrepare?: boolean) {
  const root = createRoot(document.createElement("div"));
  let voice: ReturnType<typeof useCodexRealtimeVoice>;
  function Probe() {
    const current = useCodexRealtimeVoice(
      EnvironmentId.make("env"),
      ThreadId.make("thread"),
      supportsPrepare,
    );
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
  },
);

it.each([
  { operation: "prepare", supportsPrepare: true },
  { operation: "start on a legacy server", supportsPrepare: undefined },
])("stops by the original call ID while waiting for $operation", async ({ supportsPrepare }) => {
  native.prepareRpc.mockReset();
  native.startRpc.mockReset();
  const requestStarted = Promise.withResolvers<void>();
  const release = vi.fn();
  native.getUserMedia.mockResolvedValue({ release, getAudioTracks: () => [] });
  native.createOffer.mockResolvedValue({ sdp: "test-offer" });
  const pendingRpc = supportsPrepare ? native.prepareRpc : native.startRpc;
  pendingRpc.mockImplementation((_request: unknown, { signal }: { signal: AbortSignal }) => {
    requestStarted.resolve();
    return new Promise((resolve) =>
      signal.addEventListener("abort", () => resolve({ _tag: "Failure" }), { once: true }),
    );
  });
  native.stopRpc.mockResolvedValue({ _tag: "Success" });

  const client = mountVoice(supportsPrepare);
  try {
    await client.mount();
    let started: Promise<void>;
    await act(async () => {
      started = client.voice.start();
      await requestStarted.promise;
    });
    await act(async () => {
      await client.voice.stop();
      await started!;
    });
    expect(supportsPrepare ? native.startRpc : native.prepareRpc).not.toHaveBeenCalled();
    expect(pendingRpc.mock.lastCall?.[0].input.callId).toBe("call-id");
    expect(native.stopRpc.mock.lastCall?.[2].input.callId).toBe("call-id");
    expect(release).toHaveBeenCalledOnce();
  } finally {
    await client.unmount();
  }
});

it("lets the server use its full load and start budgets before timing out", async () => {
  const prepareRequested = Promise.withResolvers<void>();
  const prepared = Promise.withResolvers<{ _tag: "Success" }>();
  const startRequested = Promise.withResolvers<void>();
  native.getUserMedia.mockResolvedValue({ release: vi.fn(), getAudioTracks: () => [] });
  native.createOffer.mockResolvedValue({ sdp: "test-offer" });
  native.prepareRpc.mockImplementation(() => {
    prepareRequested.resolve();
    return prepared.promise;
  });
  native.startRpc.mockImplementation((_request: unknown, { signal }: { signal: AbortSignal }) => {
    startRequested.resolve();
    return new Promise((resolve) =>
      signal.addEventListener("abort", () => resolve({ _tag: "Failure" }), { once: true }),
    );
  });
  native.stopRpc.mockReset().mockResolvedValue({ _tag: "Success" });

  const client = mountVoice(true);
  vi.useFakeTimers();
  try {
    await client.mount();
    let started: Promise<void>;
    await act(async () => {
      started = client.voice.start();
      await prepareRequested.promise;
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(45_000);
    });
    expect(client.voice.phase).toBe("loading");
    expect(native.stopRpc).not.toHaveBeenCalled();

    await act(async () => {
      prepared.resolve({ _tag: "Success" });
      await startRequested.promise;
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(80_000);
    });
    expect(client.voice.phase).toBe("signaling");
    expect(native.stopRpc).not.toHaveBeenCalled();
    expect(native.startRpc.mock.lastCall?.[0].input.callId).toBe(
      native.prepareRpc.mock.lastCall?.[0].input.callId,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
      await started!;
    });
    expect(client.voice.phase).toBe("error");
    expect(client.voice.failure).toBe("signaling");
    expect(native.stopRpc).toHaveBeenCalledOnce();
  } finally {
    await client.unmount();
    vi.useRealTimers();
  }
});
