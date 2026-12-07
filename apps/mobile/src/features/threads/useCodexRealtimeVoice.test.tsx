import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { useCodexRealtimeVoice } from "./useCodexRealtimeVoice";

const native = vi.hoisted(() => ({
  getUserMedia: vi.fn(),
  createOffer: vi.fn(),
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
    async setLocalDescription() {}
    close() {}
  },
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  createEnvironmentRpcCommand: () => ({ permissionAtom: () => null }),
  createEnvironmentRpcSubscriptionAtomFamily: () => () => null,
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
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));

function mountVoice() {
  const root = createRoot(document.createElement("div"));
  let voice: ReturnType<typeof useCodexRealtimeVoice>;
  function Probe() {
    const current = useCodexRealtimeVoice(EnvironmentId.make("env"), ThreadId.make("thread"));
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
