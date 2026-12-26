import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { expect, it } from "@effect/vitest";
import * as TestClock from "effect/testing/TestClock";
import * as Fiber from "effect/Fiber";
import { makePhoneControl } from "./phoneControl.ts";

it.effect("delivers only to the leased phone, once, and rejects late results", () =>
  Effect.gen(function* () {
    const broker = makePhoneControl();
    const threadId = ThreadId.make("thread");
    const poll = { threadId, lease: "local", kind: "next" } as const;
    const exchange = (input: Parameters<typeof broker.exchange>[1], client = "phone") =>
      broker.exchange(client, input);
    expect(yield* exchange({ ...poll, kind: "start" })).toEqual({ state: "ready" });
    expect(yield* exchange(poll, "another")).toEqual({ state: "closed" });
    const first = yield* Effect.forkChild(exchange(poll), { startImmediately: true });
    const action = yield* Effect.forkChild(broker.request(threadId, { action: "snapshot" }));
    const delivered = yield* Fiber.join(first);
    expect(delivered.request?.action).toBe("snapshot");
    const reply = { id: delivered.request!.id, message: "first" };
    const second = yield* Effect.forkChild(exchange({ ...poll, reply }), {
      startImmediately: true,
    });
    expect(yield* Fiber.join(action)).toEqual({ message: "first" });
    const tap = yield* Effect.forkChild(
      broker.request(threadId, { action: "tap", snapshot: "first", node: 0 }),
    );
    expect((yield* Fiber.join(second)).request?.action).toBe("tap");
    expect(yield* exchange({ ...poll, reply })).toEqual({ state: "closed" });
    expect((yield* Fiber.join(tap)).message).toContain("unknown");
    expect(yield* exchange(poll)).toEqual({ state: "closed" });
  }),
);

it.effect("lets the owner stop a waiting phone and closes a lease on an unanswered action", () =>
  Effect.gen(function* () {
    const broker = makePhoneControl();
    const threadId = ThreadId.make("thread");
    const exchange = (kind: "start" | "next" | "stop") =>
      broker.exchange("phone", { threadId, lease: "local", kind });
    yield* exchange("start");
    const waiting = yield* Effect.forkChild(exchange("next"), { startImmediately: true });
    yield* exchange("stop");
    expect(yield* Fiber.join(waiting)).toEqual({ state: "closed" });
    yield* exchange("start");
    const next = yield* Effect.forkChild(exchange("next"), { startImmediately: true });
    const action = yield* Effect.forkChild(
      broker.request(threadId, { action: "back", snapshot: "s" }),
    );
    expect((yield* Fiber.join(next)).request?.action).toBe("back");
    yield* TestClock.adjust("11 seconds");
    expect((yield* Fiber.join(action)).message).toContain("unknown");
    expect(yield* exchange("next")).toEqual({ state: "closed" });
  }),
);
