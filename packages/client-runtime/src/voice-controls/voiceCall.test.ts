import { describe, expect, it } from "vite-plus/test";
import { activeVoiceTransport, resolveLiveVoiceTransport } from "./voiceCall.ts";

describe("live voice transport", () => {
  it("only offers calls supported by both the selected driver and the device", () => {
    const both = {
      realtimeVoice: { antigravity: "pcm", codex: "webrtc" },
      codexRealtimeVoice: true,
    };
    expect(resolveLiveVoiceTransport(both, "codex", false)).toBe("webrtc");
    expect(resolveLiveVoiceTransport(both, "antigravity", false)).toBeUndefined();
    expect(resolveLiveVoiceTransport(both, "antigravity", true)).toBe("pcm");
    expect(resolveLiveVoiceTransport(both, "other", true)).toBeUndefined();
    const legacy = { codexRealtimeVoice: true };
    expect(resolveLiveVoiceTransport(legacy, "antigravity", true)).toBeUndefined();
    expect(resolveLiveVoiceTransport(legacy, "codex", true)).toBe("webrtc");
  });

  it("keeps the active call controllable until it stops, even when the server config changes", () => {
    expect(activeVoiceTransport(undefined, "connected", "idle")).toBe("pcm");
    expect(activeVoiceTransport("webrtc", "stopping", "idle")).toBe("pcm");
    expect(activeVoiceTransport("pcm", "idle", "signaling")).toBe("webrtc");
    expect(activeVoiceTransport("pcm", "idle", "error")).toBe("pcm");
    expect(activeVoiceTransport(undefined, "idle", "idle")).toBeUndefined();
  });
});
