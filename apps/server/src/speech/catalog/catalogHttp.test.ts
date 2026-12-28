import { it } from "@effect/vitest";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import {
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentCloudTtsCatalogHttpApi,
} from "@t3tools/contracts/environmentHttp";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { expect, vi } from "vite-plus/test";
import { failEnvironmentAuthInvalid } from "../../auth/http.ts";
import { redactServerSettingsForClient, ServerSettingsService } from "../../serverSettings.ts";
import { mapSettingsSecrets, SECRET_REDACTED } from "../../settingsSecrets.ts";
import * as CloudTtsCatalog from "./CloudTtsCatalog.ts";
import { catalogHttpApiLayer } from "./catalogHttp.ts";

const sessionId = Schema.decodeSync(AuthSessionId)("catalog-test");
const secretProviderId = Schema.decodeSync(SecretProviderId)("fixture");

const auth = Layer.succeed(EnvironmentAuthenticatedAuth, (effect) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const authorization = request.headers.authorization;
    if (authorization === undefined) return yield* failEnvironmentAuthInvalid("missing_credential");
    return yield* Effect.provideService(effect, EnvironmentAuthenticatedPrincipal, {
      sessionId,
      subject: "test",
      method: "bearer-access-token",
      scopes: new Set(
        authorization === "editor"
          ? [AuthOrchestrationOperateScope, AuthSettingsWriteScope]
          : authorization === "operator"
            ? [AuthOrchestrationOperateScope]
            : [],
      ),
    });
  }),
);

const base = "http://localhost/api/voice/cloud/tts/catalog";
const requestId = "00000000-0000-4000-8000-000000000001";
const text = "שלום, זו בדיקת הקראה.";
const fixtureMp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x44]);
const fixturePcm = new Uint8Array([1, 0, 254, 255]);
const settingsLayer = ServerSettingsService.layerTest({
  cloudTts: { key: "tts-fixture-key", voiceId: null },
  cloudSpeechCredentials: { elevenlabs: "speech-fixture-key" },
});

it.effect(
  "uses explicit account credentials, pages voices and serves progressive MP3 and PCM WAV",
  () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      let referencedKey: string | undefined = "gemini-ref-first";
      const read = vi.fn<SecretResolver.SecretResolver["Service"]["read"]>((references) =>
        Effect.succeed(references.map(() => referencedKey)),
      );
      let upstreamController: ReadableStreamDefaultController<Uint8Array> | undefined;
      const upstream = vi.fn<typeof globalThis.fetch>(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === "/v2/voices") {
          const scope = new Headers(init?.headers).get("xi-api-key");
          return url.searchParams.has("next_page_token")
            ? Response.json({ voices: [{ voice_id: "Second", name: "Second" }], has_more: false })
            : Response.json({
                voices: [
                  {
                    voice_id: "First",
                    name: scope === "speech-fixture-key" ? "Speech voice" : "TTS voice",
                  },
                ],
                has_more: true,
                next_page_token: "next&page+2",
              });
        }
        if (url.pathname === "/v1beta/interactions") {
          return Response.json({
            steps: [
              { type: "user_input", content: [{ type: "text", text }] },
              {
                type: "model_output",
                content: [
                  { type: "audio", mime_type: "audio/L16;rate=24000", data: fixturePcm.toBase64() },
                ],
              },
            ],
          });
        }
        return new Response(
          new ReadableStream({
            start(controller) {
              upstreamController = controller;
              controller.enqueue(fixtureMp3);
            },
          }),
          { headers: { "content-type": "audio/mpeg" } },
        );
      });
      const http = Layer.effect(
        HttpClient.HttpClient,
        HttpClient.HttpClient.pipe(
          Effect.map((client) =>
            HttpClient.transformResponse(
              client,
              Effect.provideService(FetchHttpClient.Fetch, upstream),
            ),
          ),
        ),
      ).pipe(Layer.provide(FetchHttpClient.layer));
      const routes = HttpApiBuilder.layer(
        HttpApi.make("environment").add(EnvironmentCloudTtsCatalogHttpApi),
      ).pipe(
        Layer.provide(catalogHttpApiLayer),
        Layer.provide(auth),
        Layer.provide(
          CloudTtsCatalog.layer.pipe(
            Layer.provide(Layer.succeed(ServerSettingsService, settings)),
            Layer.provide(http),
            Layer.provide(
              Layer.succeed(SecretResolver.SecretResolver, {
                read,
                invalidate: () => Effect.void,
                label: (id) => Effect.succeed(id),
              }),
            ),
          ),
        ),
        Layer.provide(HttpServer.layerServices),
      );
      const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
      yield* Effect.addFinalizer(() => Effect.promise(dispose));

      const call = (path: string, authorization?: string, body?: unknown) =>
        Effect.promise(() =>
          handler(
            new Request(`${base}${path}`, {
              method: body === undefined ? "GET" : "POST",
              headers: {
                ...(authorization === undefined ? {} : { authorization }),
                ...(body === undefined ? {} : { "content-type": "application/json" }),
              },
              ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            }),
          ),
        );
      const tts = "?provider=elevenlabs&credential=tts";
      const legacy = "?provider=elevenlabs&credential=legacy-speech";
      const gemini = "?provider=gemini&credential=tts";
      const configure = (authorization: string, provider: string, key: string | null) =>
        call("/configuration", authorization, { provider, key });
      const json = (response: Response) =>
        Effect.promise(() => response.json() as Promise<unknown>);

      expect((yield* call(tts)).status).toBe(401);
      expect((yield* call(tts, "reader")).status).toBe(403);
      expect((yield* configure("operator", "gemini", "gemini-fixture-key")).status).toBe(403);
      expect((yield* call("?provider=elevenlabs", "operator")).status).toBe(400);
      expect((yield* call("?provider=gemini&credential=legacy-speech", "operator")).status).toBe(
        400,
      );
      expect(yield* json(yield* call(gemini, "operator"))).toEqual({
        configured: false,
        voices: [],
      });
      expect(upstream).not.toHaveBeenCalled();

      const ttsResponse = yield* call(tts, "operator");
      expect(ttsResponse.headers.get("cache-control")).toBe("no-store");
      expect(yield* json(ttsResponse)).toEqual({
        voices: [
          { id: "First", name: "TTS voice" },
          { id: "Second", name: "Second" },
        ],
        configured: true,
      });
      expect(new URL(String(upstream.mock.calls[1]?.[0])).searchParams.get("next_page_token")).toBe(
        "next&page+2",
      );
      expect(yield* json(yield* call(legacy, "operator"))).toMatchObject({
        configured: true,
        voices: [{ name: "Speech voice" }, { name: "Second" }],
      });

      yield* Effect.all(
        [
          configure("editor", "elevenlabs", "tts-fixture-rotated"),
          configure("editor", "gemini", "gemini-fixture-key"),
        ],
        { concurrency: "unbounded" },
      );
      const saved = yield* settings.getSettings;
      expect(saved.cloudTts).toMatchObject({
        key: "tts-fixture-rotated",
        geminiKey: "gemini-fixture-key",
        voiceId: null,
      });
      expect(saved.cloudSpeechCredentials.elevenlabs).toBe("speech-fixture-key");
      const slots = new Set<string>();
      mapSettingsSecrets(saved, (secret) => {
        if (secret.value === "gemini-fixture-key" || secret.value === "tts-fixture-rotated")
          slots.add(secret.secretName);
        return secret;
      });
      expect(slots).toEqual(new Set(["voice-cloud-tts-elevenlabs", "voice-cloud-tts-gemini"]));
      expect(
        redactServerSettingsForClient(saved, { secretReferences: false }).cloudTts,
      ).toMatchObject({
        geminiKey: SECRET_REDACTED,
        key: SECRET_REDACTED,
      });

      const input = {
        provider: "elevenlabs",
        credential: "tts",
        voiceId: "First",
        text,
        requestId,
      };
      const streamed = yield* call("/synthesize", "operator", input);
      expect(streamed.headers.get("content-type")).toBe("audio/mpeg");
      expect(streamed.headers.get("x-accel-buffering")).toBe("no");
      const [mp3Url, mp3Init] = upstream.mock.calls.at(-1)!;
      expect(String(mp3Url)).toContain("/First/stream?output_format=mp3_44100_128");
      expect(new Headers(mp3Init?.headers).get("xi-api-key")).toBe("tts-fixture-rotated");
      expect(yield* json(new Response(mp3Init?.body))).toEqual({ text, model_id: "eleven_v3" });
      const reader = streamed.body!.getReader();
      expect((yield* Effect.promise(() => reader.read())).value).toEqual(fixtureMp3);
      upstreamController!.close();
      expect((yield* Effect.promise(() => reader.read())).done).toBe(true);
      expect((yield* call("/synthesize", "operator", input)).status).toBe(400);

      upstream.mockResolvedValueOnce(
        new Response(fixtureMp3, { headers: { "content-type": "audio/mpeg" } }),
      );
      const legacyMp3 = yield* call("/synthesize", "operator", {
        ...input,
        credential: "legacy-speech",
        requestId: "00000000-0000-4000-8000-000000000004",
      });
      expect(legacyMp3.status).toBe(200);
      yield* Effect.promise(() => legacyMp3.arrayBuffer());
      expect(new Headers(upstream.mock.calls.at(-1)?.[1]?.headers).get("xi-api-key")).toBe(
        "speech-fixture-key",
      );

      const reference = {
        provider: secretProviderId,
        reference: "gemini",
      };
      yield* settings.updateSettings({ cloudTts: { geminiKey: reference } });
      const catalog = yield* json(yield* call(gemini, "operator"));
      expect(catalog).toMatchObject({ configured: true });
      expect(catalog).toHaveProperty(
        "voices",
        expect.arrayContaining([
          {
            id: "Kore",
            name: "קורה",
            description: "יציב והחלטי",
          },
        ]),
      );
      referencedKey = "gemini-ref-rotated";
      const wav = yield* call("/synthesize", "operator", {
        ...input,
        provider: "gemini",
        voiceId: "Kore",
        requestId: "00000000-0000-4000-8000-000000000002",
      });
      expect(read).toHaveBeenNthCalledWith(1, [reference], { fresh: true });
      expect(read).toHaveBeenNthCalledWith(2, [reference], { fresh: true });
      expect(wav.headers.get("content-type")).toBe("audio/wav");
      const [geminiUrl, geminiInit] = upstream.mock.calls.at(-1)!;
      expect(String(geminiUrl)).toBe(
        "https://generativelanguage.googleapis.com/v1beta/interactions",
      );
      expect(new Headers(geminiInit?.headers).get("x-goog-api-key")).toBe("gemini-ref-rotated");
      expect(yield* json(new Response(geminiInit?.body))).toEqual({
        model: "gemini-3.8-flash-lite-tts",
        store: false,
        input: [{ type: "user_input", content: [{ type: "text", text }] }],
        response_format: { type: "audio", mime_type: "audio/l16", sample_rate: 24000 },
        generation_config: { speech_config: [{ voice: "Kore" }] },
      });
      const bytes = yield* Effect.promise(() => wav.arrayBuffer());
      const header = new DataView(bytes);
      expect(Buffer.from(bytes, 0, 4).toString("ascii")).toBe("RIFF");
      expect(header.getUint32(4, true)).toBe(bytes.byteLength - 8);
      expect(Buffer.from(bytes, 8, 4).toString("ascii")).toBe("WAVE");
      expect(header.getUint16(22, true)).toBe(1);
      expect(header.getUint32(24, true)).toBe(24_000);
      expect(header.getUint16(34, true)).toBe(16);
      expect(header.getUint32(40, true)).toBe(fixturePcm.length);
      expect(new Uint8Array(bytes, 44)).toEqual(fixturePcm);

      upstream.mockResolvedValueOnce(
        new Response(null, { status: 429, headers: { "retry-after": "3" } }),
      );
      const limited = yield* call(tts, "operator");
      expect(limited.status).toBe(429);
      expect(limited.headers.get("retry-after")).toBe("3");
      expect(yield* json(limited)).toEqual({
        _tag: "CloudTtsRateLimitError",
        retryAfterMillis: 3000,
      });

      const started = Promise.withResolvers<AbortSignal | null | undefined>();
      upstream.mockImplementationOnce(
        (_input, init) =>
          new Promise((_resolve, reject) => {
            const signal = init?.signal;
            signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
            started.resolve(signal);
          }),
      );
      const pending = yield* call("/synthesize", "operator", {
        ...input,
        provider: "gemini",
        voiceId: "Kore",
        requestId: "00000000-0000-4000-8000-000000000005",
      }).pipe(Effect.forkScoped);
      const providerSignal = yield* Effect.promise(() => started.promise);
      yield* configure("editor", "gemini", "gemini-fixture-rotated");
      const invalidated = yield* Fiber.join(pending);
      expect(providerSignal?.aborted).toBe(true);
      expect(invalidated.status).toBe(422);
      expect(yield* json(invalidated)).toMatchObject({ reason: "configuration-changed" });
      yield* settings.updateSettings({ cloudTts: { geminiKey: reference } });

      referencedKey = undefined;
      const unreadable = yield* call(gemini, "operator");
      expect(unreadable.status).toBe(422);
      expect(yield* json(unreadable)).toMatchObject({
        _tag: "CloudTtsError",
        reason: "unreadable-key",
      });
      expect(yield* json(yield* configure("editor", "elevenlabs", null))).toEqual({
        configured: false,
      });
      expect(yield* json(yield* call(tts, "operator"))).toEqual({ configured: false, voices: [] });
      expect(yield* json(yield* call(legacy, "operator"))).toMatchObject({ configured: true });
      expect(
        (yield* call("/synthesize", "operator", {
          ...input,
          requestId: "00000000-0000-4000-8000-000000000003",
        })).status,
      ).toBe(422);
    }).pipe(Effect.provide(settingsLayer)),
);
