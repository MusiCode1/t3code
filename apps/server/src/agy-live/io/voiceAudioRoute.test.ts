import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as NetAddress from "effect/net/NetAddress";
import * as Queue from "effect/Queue";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import { expect } from "vite-plus/test";
import { runVoiceAudioSocket } from "./voiceAudioRoute.ts";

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
