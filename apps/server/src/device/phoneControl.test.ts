import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { expect, it } from "@effect/vitest";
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
