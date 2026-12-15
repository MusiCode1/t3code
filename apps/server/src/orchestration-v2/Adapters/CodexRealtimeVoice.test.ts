import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { CodexAppServerClient } from "effect-codex-app-server/client";
import * as Replay from "effect-codex-app-server/replay";
import * as Voice from "./CodexRealtimeVoice.ts";

const threadId = "test-thread";
const expectOutbound = <T>(frame: T) => ({ type: "expect_outbound" as const, frame });
const inbound = (frame: unknown) => ({ type: "emit_inbound" as const, frame });
const start = expectOutbound({
  id: 1,
  method: "thread/realtime/start",
  params: {
    threadId,
    outputModality: "audio",
    version: "v3",
    transport: { type: "webrtc", sdp: "test-offer" },
  },
});
const ack = inbound({ id: 1, result: {} });
const sdp = inbound({ method: "thread/realtime/sdp", params: { threadId, sdp: "test-answer" } });
const closed = inbound({ method: "thread/realtime/closed", params: { threadId } });
const stop = [
  expectOutbound({ id: 2, method: "thread/realtime/stop", params: { threadId } }),
  closed,
  inbound({ id: 2, result: {} }),
];

const setup = (
  entries: ReadonlyArray<Replay.CodexAppServerReplayEntry>,
  options?: Parameters<typeof Replay.makeReplayDriver>[1],
) =>
  Effect.gen(function* () {
    const driver = yield* Replay.makeReplayDriver(
      {
        provider: "codex",
        protocol: "codex.app-server",
        version: "test",
        scenario: "realtime-voice",
        entries,
      },
      options,
    );
    const context = yield* Effect.scope.pipe(
      Effect.flatMap((scope) => Layer.buildWithScope(Replay.layerReplayWithDriver(driver), scope)),
    );
    const client = yield* Effect.service(CodexAppServerClient).pipe(Effect.provide(context));
    const voice = yield* Voice.register(client);
    return { voice, driver };
  });

it.effect.each([
  { label: "SDP then ACK", signaling: [sdp, ack] },
  { label: "ACK then SDP", signaling: [ack, sdp] },
])("collects $label for the requested thread and stops on scope close", ({ signaling }) =>
  Effect.gen(function* () {
    const wrongThread = inbound({
      method: "thread/realtime/sdp",
      params: { threadId: "another-thread", sdp: "wrong-answer" },
    });
    const { voice, driver } = yield* setup([start, wrongThread, ...signaling, ...stop]);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const call = yield* voice.start(threadId, "test-offer");
        expect(call.answer).toBe("test-answer");
        expect(voice.isActive(threadId)).toBe(true);
      }),
    );
    expect(voice.isActive(threadId)).toBe(false);
    expect(yield* Ref.get(driver.state)).toEqual({ cursor: 7, failure: null });
  }),
);

it.effect("observes unhandled realtime methods and new item types only during the call", () =>
  Effect.gen(function* () {
    const method = inbound({
      method: "thread/realtime/future/started",
      params: { threadId, input: "synthetic arguments" },
    });
    const newItem = inbound({
      method: "thread/realtime/item/completed",
      params: { threadId, item: { type: "turnInputAccepted", input: "synthetic content" } },
    });
    const logs: unknown[] = [];
    const logger = Logger.make(({ message }) => {
      if (
        Array.isArray(message) &&
        (message[0] === "codex.voice.realtime.notification" ||
          message[0] === "codex.voice.realtime.item")
      ) {
        logs.push(message);
      }
    });
    yield* Effect.scoped(
      Effect.gen(function* () {
        const { voice } = yield* setup([
          start,
          ack,
          method,
          newItem,
          sdp,
          stop[0]!,
          closed,
          method,
          newItem,
          stop[2]!,
        ]);
        yield* Effect.scoped(voice.start(threadId, "test-offer"));
      }),
    ).pipe(Effect.provide(Logger.layer([logger])));
    expect(logs).toEqual([
      ["codex.voice.realtime.notification", { method: "thread/realtime/future/started" }],
      ["codex.voice.realtime.item", { itemType: "turnInputAccepted" }],
    ]);
  }),
);

it.effect("releases a call after a terminal notification and does not send an extra stop", () =>
  Effect.gen(function* () {
    const { voice, driver } = yield* setup([start, ack, sdp, { ...closed, afterMs: 1 }]);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const call = yield* voice.start(threadId, "test-offer");
        yield* TestClock.adjust(1);
        expect(yield* call.awaitTerminal).toBe("closed");
      }),
    );
    expect(voice.isActive(threadId)).toBe(false);
    expect(yield* Ref.get(driver.state)).toEqual({ cursor: 4, failure: null });
  }),
);

it.effect("stops a failed signaling attempt on a provider error", () =>
  Effect.gen(function* () {
    const failure = inbound({
      method: "thread/realtime/error",
      params: { threadId, message: "provider error" },
    });
    const { voice, driver } = yield* setup([start, ack, failure, ...stop]);
    const result = yield* Effect.scoped(voice.start(threadId, "test-offer")).pipe(Effect.exit);
    expect(result._tag).toBe("Failure");
    expect(voice.isActive(threadId)).toBe(false);
    expect(yield* Ref.get(driver.state)).toEqual({ cursor: 6, failure: null });
  }),
);

it.effect("stops when the provider acknowledges start but omits SDP", () =>
  Effect.gen(function* () {
    const { voice, driver } = yield* setup([start, ack, ...stop]);
    const ready = yield* Deferred.make<void>();
    const fiber = yield* Effect.scoped(
      Deferred.succeed(ready, undefined).pipe(Effect.andThen(voice.start(threadId, "test-offer"))),
    ).pipe(Effect.forkScoped);
    yield* Deferred.await(ready);
    yield* TestClock.adjust("35 seconds");
    const result = yield* Fiber.await(fiber);
    expect(result._tag).toBe("Failure");
    expect(voice.isActive(threadId)).toBe(false);
    expect(yield* Ref.get(driver.state)).toEqual({ cursor: 5, failure: null });
  }),
);

it.effect.each([
  { label: "a late closed notification", staleSignaling: false },
  { label: "a late error, SDP, and closed notification", staleSignaling: true },
])("allows another offer despite $label from an unconfirmed stop", ({ staleSignaling }) =>
  Effect.gen(function* () {
    const stopAck = yield* Deferred.make<void>();
    const { voice, driver } = yield* setup(
      [
        start,
        ack,
        sdp,
        stop[0]!,
        { ...stop[2]!, label: "first-stop-ack" },
        expectOutbound({ ...start.frame, id: 3 }),
        inbound({ id: 3, result: {} }),
        ...(staleSignaling
          ? [
              inbound({
                method: "thread/realtime/error",
                params: { threadId, message: "old transport error" },
              }),
              sdp,
            ]
          : []),
        inbound({ method: "thread/realtime/sdp", params: { threadId, sdp: "second-answer" } }),
        closed,
        expectOutbound({ id: 4, method: "thread/realtime/stop", params: { threadId } }),
        closed,
        inbound({ id: 4, result: {} }),
      ],
      {
        beforeEmitInbound: (entry) =>
          entry.label === "first-stop-ack"
            ? Deferred.succeed(stopAck, undefined).pipe(Effect.asVoid)
            : Effect.void,
      },
    );
    const first = yield* Effect.scoped(voice.start(threadId, "test-offer")).pipe(Effect.forkScoped);
    yield* Deferred.await(stopAck);
    yield* TestClock.adjust("4 seconds");
    yield* Fiber.join(first);
    expect(voice.isActive(threadId)).toBe(false);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const second = yield* voice.start(threadId, "test-offer");
        expect(second.answer).toBe("second-answer");
        yield* TestClock.adjust("1 millis");
        expect(voice.isActive(threadId)).toBe(true);
      }),
    );
    expect(yield* Ref.get(driver.state)).toEqual({
      cursor: staleSignaling ? 14 : 12,
      failure: null,
    });
  }),
);
