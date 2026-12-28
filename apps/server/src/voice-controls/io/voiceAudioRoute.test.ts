import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { it } from "@effect/vitest";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { VOICE_AUDIO_PATH } from "@t3tools/contracts/voice";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as NetAddress from "effect/net/NetAddress";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { expect } from "vite-plus/test";
import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as RealtimeVoice from "../../orchestration-v2/RealtimeVoice.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import { runVoiceAudioSocket, voiceAudioRouteLayer } from "./voiceAudioRoute.ts";

const connect = Effect.fn("test.voiceAudio.connect")(function* () {
  const captured = yield* Queue.unbounded<Uint8Array>();
  const listening = yield* Deferred.make<(event: Uint8Array | "clear") => void>();
  const ended = yield* Deferred.make<void>();
  const audio = {
    capture: (pcm: Uint8Array) => void Queue.offerUnsafe(captured, pcm),
    listen: (listener: (event: Uint8Array | "clear") => void) => {
      Deferred.doneUnsafe(listening, Effect.succeed(listener));
      return () => {};
    },
    ended: Deferred.await(ended),
  };
  yield* Layer.build(
    HttpRouter.serve(
      HttpRouter.add(
        "GET",
        "/call",
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          yield* runVoiceAudioSocket(yield* request.upgrade, audio);
          return HttpServerResponse.empty();
        }).pipe(Effect.scoped),
      ),
      { disableLogger: true, disableListenLog: true },
    ),
  );
  const address = (yield* HttpServer.HttpServer).address as NetAddress.InetAddress;
  const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
  const socket = new WebSocket(`ws://${host}:${address.port}/call`);
  socket.binaryType = "arraybuffer";
  const received = yield* Queue.unbounded<unknown>();
  socket.addEventListener("message", ({ data }) =>
    Queue.offerUnsafe(received, typeof data === "string" ? JSON.parse(data) : new Uint8Array(data)),
  );
  const closed = yield* Deferred.make<number>();
  socket.addEventListener("close", ({ code }) => Deferred.doneUnsafe(closed, Effect.succeed(code)));
  expect(yield* Queue.take(received)).toEqual({ type: "ready" });
  return {
    socket,
    captured,
    received,
    closed: Deferred.await(closed),
    speak: yield* Deferred.await(listening),
    end: Deferred.succeed(ended, undefined),
  };
});

it.live("carries microphone audio, speech and interruptions, then closes with the call", () =>
  Effect.gen(function* () {
    const call = yield* connect();
    call.socket.send(Uint8Array.of(1, 2));
    expect(yield* Queue.take(call.captured)).toEqual(Uint8Array.of(1, 2));
    call.speak(Uint8Array.of(3, 4));
    expect(yield* Queue.take(call.received)).toEqual(Uint8Array.of(3, 4));
    // Speech still waiting when the user interrupts is never sent.
    call.speak(Uint8Array.of(5, 6));
    call.speak("clear");
    expect(yield* Queue.take(call.received)).toEqual({ type: "clear" });
    yield* call.end;
    expect(yield* call.closed).toBe(1000);
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.live("refuses audio that would break sample alignment", () =>
  Effect.gen(function* () {
    const call = yield* connect();
    call.socket.send(Uint8Array.of(1, 2, 3));
    expect(yield* call.closed).toBe(1008);
    expect(yield* Queue.size(call.captured)).toBe(0);
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

const serveRoute = Effect.fn("test.voiceAudio.serveRoute")(function* () {
  const layerNode = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
  const layerConfig = ServerConfig.layerTest(process.cwd(), {
    prefix: "t3-voice-audio-",
  }).pipe(Layer.provide(layerNode));
  const layerDatabase = SqlitePersistence.layerMemory;
  const layerSecretStore = ServerSecretStore.layer.pipe(
    Layer.provide(layerConfig),
    Layer.provide(layerNode),
  );
  const layerAuth = EnvironmentAuth.layer.pipe(
    Layer.provide(ManagedPolicy.layerTest()),
    Layer.provide(layerSecretStore),
    Layer.provide(ServerEnvironment.layerIdentity),
    Layer.provide(layerConfig),
    Layer.provideMerge(layerDatabase),
    Layer.provide(layerNode),
  );
  const released = yield* Deferred.make<void>();
  const ended = yield* Deferred.make<void>();
  const voiceLayer = Layer.succeed(RealtimeVoice.RealtimeVoice, {
    ...RealtimeVoice.unavailable,
    openAudio: () =>
      Effect.acquireRelease(
        Effect.succeed({
          capture: () => {},
          listen: () => () => {},
          ended: Deferred.await(ended),
        }),
        () => Deferred.succeed(released, undefined).pipe(Effect.asVoid),
      ),
  });
  const services = yield* Layer.build(
    HttpRouter.serve(voiceAudioRouteLayer, { disableLogger: true, disableListenLog: true }).pipe(
      Layer.provideMerge(NodeHttpServer.layerTest),
      Layer.provideMerge(voiceLayer),
      Layer.provideMerge(layerAuth),
    ),
  );
  const auth = Context.get(services, EnvironmentAuth.EnvironmentAuth);
  const origin = new URL(
    HttpServer.formatAddress(Context.get(services, HttpServer.HttpServer).address),
  );
  const session = yield* auth.issueSession({
    scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
  });
  const otherSession = yield* auth.issueSession({
    scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
  });
  const { ticket } = yield* auth.issueWebSocketTicket(session, { use: "media" });
  const socket = yield* Effect.acquireRelease(
    Effect.sync(
      () =>
        new NodeWS.WebSocket(
          `ws://${origin.host}${VOICE_AUDIO_PATH}?threadId=thread-1&callId=00000000-0000-4000-8000-000000000001&wsTicket=${encodeURIComponent(Redacted.value(ticket))}`,
        ),
    ),
    (ws) => Effect.sync(() => ws.terminate()),
  );
  const ready = yield* Deferred.make<string>();
  const closed = yield* Deferred.make<number>();
  socket.on("message", (data) => {
    if (String(data).includes('"ready"')) Deferred.doneUnsafe(ready, Effect.succeed("ready"));
  });
  socket.on("unexpected-response", (_req, res) =>
    Deferred.doneUnsafe(ready, Effect.succeed(`Unexpected HTTP ${res.statusCode}`)),
  );
  socket.on("error", (err) => Deferred.doneUnsafe(ready, Effect.succeed(String(err))));
  socket.on("close", (code) => Deferred.doneUnsafe(closed, Effect.succeed(code)));
  expect(yield* Deferred.await(ready).pipe(Effect.timeout("5 seconds"))).toBe("ready");
  return {
    auth,
    session,
    otherSession,
    socket,
    closed: Deferred.await(closed),
    released: Deferred.await(released),
  };
});

it.live("closes the audio socket and releases the call when the session is revoked", () =>
  Effect.gen(function* () {
    const route = yield* serveRoute();
    const revoked = yield* route.auth.revokeClientSession(
      route.otherSession.sessionId,
      route.session.sessionId,
    );
    expect(revoked).toBe(true);
    yield* route.closed.pipe(Effect.timeout("5 seconds"));
    yield* route.released.pipe(Effect.timeout("5 seconds"));
  }).pipe(Effect.scoped),
);

it.live("releases the call lease promptly when the client drops the audio socket", () =>
  Effect.gen(function* () {
    const route = yield* serveRoute();
    route.socket.terminate();
    yield* route.released.pipe(Effect.timeout("5 seconds"));
  }).pipe(Effect.scoped),
);
