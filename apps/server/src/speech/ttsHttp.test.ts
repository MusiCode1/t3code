// oxlint-disable effecttsgo/global-fetch-in-effect, effecttsgo/node-builtin-import -- Tests use the HTTP streaming boundary on loopback.
import * as NodeHttp from "node:http";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@t3tools/contracts/auth";
import { EnvironmentCloudTtsHttpApi } from "@t3tools/contracts/environmentHttp";
import type { AuthEnvironmentScope } from "@t3tools/contracts/auth";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as TestClock from "effect/testing/TestClock";
import { expect, vi } from "vite-plus/test";
import { makeDpopKey } from "../auth/dpop.testkit.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as AuthHttp from "../auth/http.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CloudTts from "./CloudTts.ts";
import { MAX_VOICE_HTTP_BODY_BYTES } from "./bodyLimit.ts";
import { ttsHttpApiLayer } from "./ttsHttp.ts";

const authLayer = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-tts-http-test-" })),
);

it.effect(
  "protects the cloud TTS HTTP API with DPoP and scopes and returns complete uncached MP3",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_800_000_000_000);
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const key = makeDpopKey();
      const tokenFor = Effect.fnUntraced(function* (...scopes: AuthEnvironmentScope[]) {
        const { credential } = yield* auth.createPairingLink({ scopes });
        const token = yield* auth.exchangeBootstrapCredentialForAccessToken(
          credential,
          scopes,
          { deviceType: "desktop", os: "test", browser: "test", ipAddress: "127.0.0.1" },
          { proofKeyThumbprint: key.thumbprint },
        );
        expect(token.token_type).toBe("DPoP");
        return token.access_token;
      });
      const reader = yield* tokenFor(AuthOrchestrationReadScope);
      const operator = yield* tokenFor(AuthOrchestrationOperateScope);
      const editor = yield* tokenFor(AuthSettingsWriteScope, AuthOrchestrationOperateScope);
      const audio = new Uint8Array([0xff, 0xfb, 0x90, 0x44]);
      const upstream = vi.fn<typeof fetch>(
        async () => new Response(audio, { headers: { "content-type": "audio/mpeg" } }),
      );
      const fakeHttp = Layer.effect(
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
        HttpApi.make("environment").add(EnvironmentCloudTtsHttpApi),
      ).pipe(
        Layer.provide(ttsHttpApiLayer),
        Layer.provide(AuthHttp.layerAuthenticatedAuth),
        Layer.provide(Layer.succeed(EnvironmentAuth.EnvironmentAuth, auth)),
        Layer.provide(
          CloudTts.layer.pipe(
            Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
            Layer.provide(
              Layer.succeed(SecretResolver.SecretResolver, {
                read: (references) => Effect.succeed(references.map(() => undefined)),
                invalidate: () => Effect.void,
                label: (id) => Effect.succeed(id),
              }),
            ),
            Layer.provide(fakeHttp),
          ),
        ),
      );
      const server = NodeHttp.createServer();
      const http = NodeHttpServer.layer(() => server, { host: "127.0.0.1", port: 0 });
      const context = yield* Layer.build(
        HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }).pipe(
          Layer.provideMerge(http),
        ),
      );
      const { address } = Context.get(context, HttpServer.HttpServer);
      if (address._tag !== "InetAddressV4" && address._tag !== "InetAddressV6")
        return yield* Effect.die("Expected a loopback TCP listener");
      const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
      const base = `http://${host}:${address.port}/api/voice/cloud/tts/`;
      const call = (path: string, token: string, options?: { body: unknown; signed?: boolean }) =>
        Effect.gen(function* () {
          const method = options ? "POST" : "GET";
          const url = new URL(path, base).href;
          const iat = Math.floor((yield* Clock.currentTimeMillis) / 1000);
          const headers = {
            authorization: `DPoP ${token}`,
            ...(options?.signed === false ? {} : { dpop: key.sign({ method, url, token, iat }) }),
            ...(options ? { "content-type": "application/json" } : {}),
          };
          const body = options?.body;
          return yield* Effect.promise(() =>
            fetch(url, {
              method,
              headers,
              ...(body instanceof ReadableStream
                ? { body, duplex: "half" }
                : options
                  ? { body: JSON.stringify(body) }
                  : {}),
            }),
          );
        });
      const configure = (token: string, body: unknown) => call("configuration", token, { body });
      const synthesize = (token: string, text: string, signed = true) =>
        call("synthesize", token, { body: { text }, signed });

      const unsigned = yield* synthesize(editor, "fixture", false);
      expect(unsigned.status).toBe(401);
      expect(unsigned.headers.get("www-authenticate")).toContain("DPoP");
      expect((yield* synthesize(reader, "fixture")).status).toBe(403);
      expect((yield* call("configuration", reader)).status).toBe(403);
      expect((yield* configure(operator, { voiceId: "FixtureVoice" })).status).toBe(403);
      expect((yield* configure(editor, { voiceId: "../other", key: "fake-api-key" })).status).toBe(
        400,
      );
      expect((yield* synthesize(operator, "   ")).status).toBe(400);
      expect((yield* synthesize(operator, "😀".repeat(5001))).status).toBe(400);
      const tooLarge = yield* call("synthesize", operator, {
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(MAX_VOICE_HTTP_BODY_BYTES).fill(0x20));
            controller.enqueue(new Uint8Array([0x20]));
            controller.close();
          },
        }),
      });
      expect(tooLarge.status).toBe(413);
      expect((yield* synthesize(operator, "fixture")).status).toBe(422);
      expect(upstream).not.toHaveBeenCalled();

      const saved = yield* configure(editor, { voiceId: "FixtureVoice", key: "fake-api-key" });
      expect(saved.status).toBe(200);
      const metadata = { provider: "elevenlabs", voiceId: "FixtureVoice", configured: true };
      expect(yield* Effect.promise(() => saved.json())).toEqual(metadata);
      const read = yield* call("configuration", operator);
      expect(read.headers.get("cache-control")).toBe("no-store");
      expect(yield* Effect.promise(() => read.json())).toEqual(metadata);

      const reading = Promise.withResolvers<void>();
      server.prependOnceListener("request", (incoming) => {
        incoming.on("newListener", (event) => {
          if (event === "data" || event === "readable") reading.resolve();
        });
      });
      const uploadUrl = new URL("synthesize", base).href;
      const iat = Math.floor((yield* Clock.currentTimeMillis) / 1000);
      const result = Promise.withResolvers<{ status: number | undefined; text: string }>();
      const readError = (error: Error) =>
        result.resolve({ status: undefined, text: error.message });
      const upload = yield* Effect.acquireRelease(
        Effect.sync(() => {
          const stream = NodeHttp.request(
            uploadUrl,
            {
              method: "POST",
              headers: {
                authorization: `DPoP ${operator}`,
                dpop: key.sign({ method: "POST", url: uploadUrl, token: operator, iat }),
                "content-type": "application/json",
              },
            },
            (response) => {
              let text = "";
              response.setEncoding("utf8");
              response.on("data", (chunk: string) => {
                text += chunk;
              });
              response.once("end", () => result.resolve({ status: response.statusCode, text }));
              response.once("error", readError);
            },
          );
          stream.once("error", readError);
          stream.write('{"text":"unfinished');
          return stream;
        }),
        (stream) => Effect.sync(() => stream.destroy()),
      );
      yield* Effect.promise(() => reading.promise);
      yield* TestClock.adjust("60 seconds");
      const timedOut = yield* Effect.promise(() => result.promise);
      upload.destroy();
      expect(timedOut.status).toBe(504);
      expect(JSON.parse(timedOut.text)).toMatchObject({ _tag: "CloudTtsTimeoutError" });
      expect(upstream).not.toHaveBeenCalled();

      const success = yield* synthesize(operator, "שלום");
      expect(success.status).toBe(200);
      expect(success.headers.get("content-type")).toBe("audio/mpeg");
      expect(success.headers.get("cache-control")).toBe("no-store");
      expect(new Uint8Array(yield* Effect.promise(() => success.arrayBuffer()))).toEqual(audio);

      upstream.mockResolvedValueOnce(new Response("private provider response", { status: 401 }));
      const rejectedKey = yield* synthesize(operator, "private selected text");
      expect(rejectedKey.status).toBe(422);
      expect(rejectedKey.headers.get("www-authenticate")).toBeNull();
      const rejection = yield* Effect.promise(() => rejectedKey.text());
      expect(JSON.parse(rejection)).toMatchObject({ reason: "rejected-key" });
      for (const secret of ["fake-api-key", "private provider response", "private selected text"]) {
        expect(rejection).not.toContain(secret);
      }

      upstream.mockResolvedValueOnce(
        new Response(null, { status: 429, headers: { "retry-after": "5" } }),
      );
      const limited = yield* synthesize(operator, "fixture");
      expect(limited.status).toBe(429);
      expect(limited.headers.get("retry-after")).toBe("5");
      expect(yield* Effect.promise(() => limited.json())).toMatchObject({ retryAfterMillis: 5000 });
      const cleared = yield* configure(editor, { key: null });
      expect(yield* Effect.promise(() => cleared.json())).toEqual({
        ...metadata,
        configured: false,
      });
      expect((yield* synthesize(operator, "fixture")).status).toBe(422);
      expect(upstream).toHaveBeenCalledTimes(3);

      const selected = {
        provider: "elevenlabs",
        voiceId: "FixtureVoice",
        text: "שלום, זו בדיקה.",
        requestId: "52f9151c-97e4-4d38-9f31-fdcb8e122f8a",
      };
      const stream = (token: string, body: unknown = selected) =>
        call("synthesize/stream", token, { body });
      yield* configure(editor, { voiceId: "NewVoice", key: "fake-api-key" });
      expect((yield* stream(reader)).status).toBe(403);
      const stale = yield* stream(operator);
      expect(stale.status).toBe(422);
      expect(yield* Effect.promise(() => stale.json())).toMatchObject({
        reason: "configuration-changed",
      });
      expect(upstream).toHaveBeenCalledTimes(3);

      const tail = Promise.withResolvers<void>();
      upstream.mockResolvedValueOnce(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(audio);
            },
            async pull(controller) {
              await tail.promise;
              controller.enqueue(audio);
              controller.close();
            },
          }),
          { headers: { "content-type": "audio/mpeg" } },
        ),
      );
      const streamed = yield* stream(operator, { ...selected, voiceId: "NewVoice" });
      expect(streamed.status).toBe(200);
      expect(streamed.headers.get("content-length")).toBeNull();
      const downstream = streamed.body!.getReader();
      const first = yield* Effect.promise(() => downstream.read());
      expect(first.value).toEqual(audio);
      tail.resolve();
      expect((yield* Effect.promise(() => downstream.read())).value).toEqual(audio);
      expect((yield* Effect.promise(() => downstream.read())).done).toBe(true);
      expect((yield* stream(operator, { ...selected, voiceId: "NewVoice" })).status).toBe(400);
      expect(upstream).toHaveBeenCalledTimes(4);
      const [streamUrl, init] = upstream.mock.calls[3]!;
      expect(String(streamUrl)).toContain("/NewVoice/stream?output_format=mp3_44100_128");
      expect(JSON.parse(String(init?.body))).toEqual({
        text: selected.text,
        model_id: "eleven_v3",
      });
    }).pipe(
      Effect.scoped,
      Effect.provide(
        authLayer.pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
      ),
    ),
);
