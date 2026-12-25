import { expect, it } from "vite-plus/test";
import { enabledVoiceTransports } from "./realtimeVoice.ts";

it("offers voice only for providers the server opted into and the platform supports", () => {
  const both = { T3CODE_EXPERIMENTAL_CODEX_VOICE: "1", T3CODE_EXPERIMENTAL_AGY_LIVE: "1" };
  expect(enabledVoiceTransports({ environment: {}, platform: "linux" })).toEqual({});
  expect(
    enabledVoiceTransports({
      environment: { T3CODE_EXPERIMENTAL_AGY_LIVE: "0" },
      platform: "linux",
    }),
  ).toEqual({});
  expect(enabledVoiceTransports({ environment: both, platform: "linux" })).toEqual({
    codex: "webrtc",
    antigravity: "pcm",
  });
  expect(enabledVoiceTransports({ environment: both, platform: "win32" })).toEqual({
    codex: "webrtc",
  });
});
