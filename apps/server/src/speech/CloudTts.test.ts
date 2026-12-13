import { it } from "@effect/vitest";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as TestClock from "effect/testing/TestClock";
import { expect, vi } from "vite-plus/test";
import * as ServerSettings from "../serverSettings.ts";
import { CloudTts, layer } from "./CloudTts.ts";

const fakeService = layer.pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
  Layer.provide(
    Layer.succeed(SecretResolver.SecretResolver, {
      read: (references) => Effect.succeed(references.map(() => undefined)),
      invalidate: () => Effect.void,
      label: (id) => Effect.succeed(id),
    }),
  ),
);
const audio = new Uint8Array([0xff, 0xfb, 0x90, 0x44]);
const mp3 = (
  body: ConstructorParameters<typeof Response>[0] = audio,
  headers?: Record<string, string>,
) =>
  new Response(body, {
    headers: { "content-type": "audio/mpeg", ...headers },
  });
const configure = (tts: CloudTts["Service"]) =>
  tts.updateConfiguration({ key: Redacted.make("fixture-key"), voiceId: "Fixture_1-voice" });

it.effect(
  "uses the chosen voice and model, keeps Unicode text, and applies credential changes",
  () =>
    Effect.gen(function* () {
      const fetch = vi.fn<typeof globalThis.fetch>(async () => mp3());
      const tts = yield* CloudTts;
      const text = "שלום, זו בדיקת הקראה.";
      const synthesize = (input = text) =>
        tts.synthesize(input).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));

      expect(yield* Effect.flip(synthesize())).toMatchObject({ reason: "missing-configuration" });
      expect(yield* configure(tts)).toEqual({
        provider: "elevenlabs",
        voiceId: "Fixture_1-voice",
        configured: true,
      });
      for (const invalid of ["", " \n\t ", "😀".repeat(5_001)]) {
        expect(yield* Effect.flip(synthesize(invalid))).toMatchObject({
          _tag: "CloudTtsInputError",
        });
      }
      expect(fetch).not.toHaveBeenCalled();
      expect(yield* synthesize()).toEqual(audio);
      const [url, init] = fetch.mock.calls[0]!;
      expect(String(url)).toBe(
        "https://api.elevenlabs.io/v1/text-to-speech/Fixture_1-voice?output_format=mp3_44100_128",
      );
      expect(init).toMatchObject({ method: "POST", redirect: "error" });
      expect(new Headers(init?.headers).get("xi-api-key")).toBe("fixture-key");
      const body = yield* Effect.promise(() => new Response(init?.body).json());
      expect(body).toEqual({ text, model_id: "eleven_v3" });

      yield* Effect.all(
        [
          tts.updateConfiguration({ voiceId: "NewVoice" }),
          tts.updateConfiguration({ key: Redacted.make("fixture-replacement") }),
        ],
        { concurrency: "unbounded" },
      );
      expect(yield* synthesize("😀".repeat(5_000))).toEqual(audio);
      expect(String(fetch.mock.calls[1]?.[0])).toContain("/NewVoice?");
      expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get("xi-api-key")).toBe(
        "fixture-replacement",
      );
      expect(yield* tts.updateConfiguration({ key: null })).toEqual({
        provider: "elevenlabs",
        voiceId: "NewVoice",
        configured: false,
      });
      expect(yield* Effect.flip(synthesize())).toMatchObject({ reason: "missing-configuration" });
      expect(fetch).toHaveBeenCalledTimes(2);
    }).pipe(Effect.provide(fakeService)),
);

it.effect("bounds the streamed response and maps provider failures without retrying", () =>
  Effect.gen(function* () {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const tts = yield* CloudTts;
    yield* configure(tts);
    const synthesize = tts
      .synthesize("fixture")
      .pipe(Effect.flip, Effect.provideService(FetchHttpClient.Fetch, fetch));
    for (const status of [401, 403]) {
      fetch.mockResolvedValueOnce(new Response("private provider diagnostic", { status }));
      const error = yield* synthesize;
      expect(error).toMatchObject({ reason: "rejected-key" });
      expect(JSON.stringify(error)).not.toContain("private provider diagnostic");
    }
    fetch.mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { "retry-after": "4" } }),
    );
    expect(yield* synthesize).toMatchObject({
      _tag: "CloudTtsRateLimitError",
      retryAfterMillis: 4000,
    });
    const truncated = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error("provider stream cut off"));
      },
    });
    const oversized = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(16 * 1024 * 1024));
        controller.enqueue(new Uint8Array(1));
        controller.close();
      },
    });
    for (const response of [
      new Response(null, { status: 302, headers: { location: "https://example.test/other" } }),
      new Response(null, { status: 503 }),
      Response.json({ diagnostic: "not audio" }),
      mp3(null),
      mp3(audio, { "content-length": String(audio.length + 1) }),
      mp3(audio, { "content-length": String(16 * 1024 * 1024 + 1) }),
      mp3(truncated),
      mp3(oversized),
    ]) {
      fetch.mockResolvedValueOnce(response);
      expect(yield* synthesize).toMatchObject({ _tag: "CloudTtsUnavailableError" });
    }
    expect(fetch).toHaveBeenCalledTimes(11);
  }).pipe(Effect.provide(fakeService)),
);

it.effect("times out while reading audio and aborts the provider request", () =>
  Effect.gen(function* () {
    const tts = yield* CloudTts;
    yield* configure(tts);
    const reading = Promise.withResolvers<void>();
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      mp3(
        new ReadableStream({
          pull() {
            reading.resolve();
          },
        }),
      ),
    );
    const fiber = yield* tts
      .synthesize("fixture")
      .pipe(Effect.flip, Effect.provideService(FetchHttpClient.Fetch, fetch), Effect.forkChild);
    yield* Effect.promise(() => reading.promise);
    yield* TestClock.adjust("60 seconds");
    expect(yield* Fiber.join(fiber)).toMatchObject({ _tag: "CloudTtsTimeoutError" });
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
  }).pipe(Effect.provide(fakeService)),
);
