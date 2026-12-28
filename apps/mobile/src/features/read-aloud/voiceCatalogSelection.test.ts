import {
  DEFAULT_READ_ALOUD_SETTINGS,
  SPEECH_SYNTHESIS_MAX_TEXT,
} from "@t3tools/contracts/readAloud";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import {
  inheritedSelection,
  messageVoiceConflict,
  playbackSettings,
  playbackTextLimit,
  selectionForEnvironment,
  voiceSelection,
  withProjectVoice,
  type VoiceCatalogSelections,
} from "./voiceCatalogSelection";
import { validateReadAloudWav } from "./voiceCatalogWav";

const first = EnvironmentId.make("first");
const second = EnvironmentId.make("second");

describe("Android voice catalog playback", () => {
  it("caps catalog and legacy requests separately from environment and device speech", () => {
    expect(playbackTextLimit(playbackSettings(first, undefined, undefined, "server"))).toBe(5000);
    expect(
      playbackTextLimit(
        playbackSettings(first, undefined, {
          provider: "gemini",
          credential: "tts",
          voice: "Kore",
          model: "",
        }),
      ),
    ).toBe(5000);
    expect(
      playbackTextLimit({ ...DEFAULT_READ_ALOUD_SETTINGS, provider: "system" }),
    ).toBeUndefined();
    expect(playbackTextLimit({ ...DEFAULT_READ_ALOUD_SETTINGS, provider: "local" })).toBe(
      SPEECH_SYNTHESIS_MAX_TEXT,
    );
  });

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

  it("requires a choice before combining an older Android voice with automatic server speech", () => {
    const legacy = { ...DEFAULT_READ_ALOUD_SETTINGS, provider: "system", voice: "device" } as const;
    const choices = messageVoiceConflict(legacy, undefined, "server");
    expect(choices?.device.voice).toBe("device");
    expect(playbackSettings(first, legacy, choices?.server)).toMatchObject({
      environmentId: first,
      catalogVoice: { voiceId: "server", provider: "elevenlabs", credential: "tts" },
    });
    expect(messageVoiceConflict(legacy, choices?.device, "server")).toBeUndefined();
    expect(messageVoiceConflict(legacy, undefined, null)).toBeUndefined();
    expect(messageVoiceConflict(DEFAULT_READ_ALOUD_SETTINGS, undefined, "server")).toBeUndefined();
    expect(inheritedSelection(first, DEFAULT_READ_ALOUD_SETTINGS, "server")?.provider).toBe("off");
    expect(inheritedSelection(first, undefined, "server")).toEqual(choices?.server);
  });

  it("changing only playback speed keeps the configured server voice", () => {
    expect(
      playbackSettings(first, undefined, undefined, "server", {
        speed: 1.25,
        backgroundPlayback: false,
        skipCodeBlocks: true,
      }),
    ).toMatchObject({
      provider: "elevenlabs",
      legacyServerVoice: "server",
      speed: 1.25,
      backgroundPlayback: false,
    });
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

  it("uses a project voice only in its project and environment, until it is returned or removed", () => {
    const voice = (id: string) =>
      ({ provider: "gemini", voice: id, model: "", credential: "tts" }) as const;
    const [app, site] = [ProjectId.make("app"), ProjectId.make("site")];
    let voices = withProjectVoice(undefined, first, app, voice("App"));
    voices = withProjectVoice(voices, first, site, voice("Site"));
    const chosen = (environment: EnvironmentId, project: ProjectId | null) =>
      voiceSelection(
        {
          voiceCatalogSelections: { [first]: voice("First"), [second]: voice("Second") },
          projectVoiceSelections: voices,
        },
        environment,
        project,
      )?.voice;
    expect([chosen(first, app), chosen(first, site), chosen(first, null)]).toEqual([
      "App",
      "Site",
      "First",
    ]);
    expect(chosen(second, app)).toBe("Second");
    voices = withProjectVoice(voices, first, app, null, new Set([app]));
    expect(chosen(first, app)).toBe("First");
    expect(voices[first]).toEqual({});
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
