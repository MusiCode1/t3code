import { DEFAULT_READ_ALOUD_SETTINGS, EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  playbackSettings,
  selectionForEnvironment,
  type VoiceCatalogSelections,
} from "./voiceCatalogSelection";
import { validateReadAloudWav } from "./voiceCatalogWav";

const first = EnvironmentId.make("first");
const second = EnvironmentId.make("second");

describe("Android voice catalog playback", () => {
  it("uses the existing server-only voice only when there is no prior manual choice", () => {
    expect(playbackSettings(first, undefined, undefined, "server-voice")).toMatchObject({
      environmentId: first,
      provider: "elevenlabs",
      legacyServerVoice: "server-voice",
    });
    const off = { ...DEFAULT_READ_ALOUD_SETTINGS, speed: 1.25 };
    expect(playbackSettings(first, off, undefined, "server-voice")).toBe(off);
    const old = { ...off, provider: "elevenlabs", environmentId: second, voice: "legacy" } as const;
    expect(playbackSettings(first, old, undefined, "server-voice")).toBe(old);
  });

  it("keeps explicitly selected source and voice isolated per environment", () => {
    const selections = {
      [first]: {
        provider: "elevenlabs",
        voice: "legacy-id",
        model: "",
        credential: "legacy-speech",
      },
      [second]: { provider: "gemini", voice: "Kore", model: "", credential: "tts" },
    } satisfies VoiceCatalogSelections;
    expect(
      playbackSettings(first, undefined, selectionForEnvironment(selections, first)),
    ).toMatchObject({
      environmentId: first,
      catalogVoice: { provider: "elevenlabs", voiceId: "legacy-id", credential: "legacy-speech" },
    });
    expect(
      playbackSettings(second, undefined, selectionForEnvironment(selections, second)),
    ).toMatchObject({
      environmentId: second,
      catalogVoice: { provider: "gemini", voiceId: "Kore", credential: "tts" },
    });
    expect(selectionForEnvironment(selections, EnvironmentId.make("other"))).toBeUndefined();
  });

  it("accepts PCM WAV and rejects truncated audio before writing it to a player", () => {
    const wav = Uint8Array.from(
      Buffer.from(
        "524946462600000057415645666d74201000000001000100c05d000080bb00000200100064617461020000000000",
        "hex",
      ),
    );
    expect(() => validateReadAloudWav(wav)).not.toThrow();
    expect(() => validateReadAloudWav(wav.subarray(0, -1))).toThrow();
    wav[20] = 3;
    expect(() => validateReadAloudWav(wav)).toThrow();
  });
});
