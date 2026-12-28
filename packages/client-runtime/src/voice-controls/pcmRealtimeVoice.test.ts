import { describe, expect, it } from "vite-plus/test";
import { initialPcmVoiceState, reducePcmVoice } from "./pcmRealtimeVoice.ts";

describe("pcmRealtimeVoice", () => {
  it("transitions cleanly through start, connect, mute, and stop", () => {
    let state = initialPcmVoiceState;
    state = reducePcmVoice(state, { type: "start" });
    expect(state).toEqual({ phase: "microphone", muted: false, failure: null });

    state = reducePcmVoice(state, { type: "loading" });
    expect(state.phase).toBe("loading");

    state = reducePcmVoice(state, { type: "connecting" });
    expect(state.phase).toBe("connecting");

    state = reducePcmVoice(state, { type: "connected" });
    expect(state.phase).toBe("connected");

    state = reducePcmVoice(state, { type: "toggleMute" });
    expect(state.muted).toBe(true);
    state = reducePcmVoice(state, { type: "toggleMute" });
    expect(state.muted).toBe(false);

    state = reducePcmVoice(state, { type: "stopping" });
    expect(state.phase).toBe("stopping");

    state = reducePcmVoice(state, { type: "stopped" });
    expect(state).toEqual(initialPcmVoiceState);
  });

  it("records failures and clears mute on stop", () => {
    let state = reducePcmVoice(initialPcmVoiceState, { type: "start" });
    state = reducePcmVoice(state, { type: "loading" });
    state = reducePcmVoice(state, { type: "connecting" });
    state = reducePcmVoice(state, { type: "connected" });
    state = reducePcmVoice(state, { type: "toggleMute" });
    state = reducePcmVoice(state, { type: "stopped", failure: "connection" });
    expect(state).toEqual({ phase: "error", muted: false, failure: "connection" });
  });
});
