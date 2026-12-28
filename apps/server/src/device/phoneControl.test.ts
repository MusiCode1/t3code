import type { PhoneAction } from "@t3tools/contracts/phoneControl";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import { expect, it } from "@effect/vitest";
import * as TestClock from "effect/testing/TestClock";
import * as Fiber from "effect/Fiber";
import { makePhoneControl } from "./phoneControl.ts";

it.effect("forwards app and gesture arguments and refuses overlapping requests", () =>
  Effect.gen(function* () {
    const broker = makePhoneControl();
    const phone = Symbol();
    const threadId = ThreadId.make("thread");
    const poll = { threadId, lease: "local", kind: "next" } as const;
    yield* broker.exchange(phone, { ...poll, kind: "start" });
    let waiting = yield* Effect.forkChild(broker.exchange(phone, poll), { startImmediately: true });
    for (const action of [
      { action: "list_apps", text: "maps" },
      { action: "open_app", text: "com.example.maps" },
      { action: "swipe", text: "left" },
      { action: "scroll", snapshot: "s", node: 0, text: "back" },
      { action: "scroll", snapshot: "s", node: 0, text: "forward" },
    ] as const) {
      const result = yield* Effect.forkChild(broker.request(threadId, action));
      const { request } = yield* Fiber.join(waiting);
      expect(request).toEqual({ ...action, id: expect.any(String) });
      expect((yield* broker.request(threadId, action)).message).toContain("busy");
      const reply = { id: request!.id, message: action.action };
      waiting = yield* Effect.forkChild(broker.exchange(phone, { ...poll, reply }), {
        startImmediately: true,
      });
      expect(yield* Fiber.join(result)).toEqual({ message: action.action });
    }
    yield* broker.disconnect(phone);
    expect(yield* Fiber.join(waiting)).toEqual({ state: "closed" });
  }),
);

it.effect("delivers only to the leased phone, once, and rejects late results", () =>
  Effect.gen(function* () {
    const broker = makePhoneControl();
    const phone = Symbol();
    const threadId = ThreadId.make("thread");
    const poll = { threadId, lease: "local", kind: "next" } as const;
    const exchange = (input: Parameters<typeof broker.exchange>[1], client = phone) =>
      broker.exchange(client, input);
    expect(yield* exchange({ ...poll, kind: "start" })).toEqual({ state: "ready" });
    expect(yield* exchange(poll, Symbol())).toEqual({ state: "closed" });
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
    const phone = Symbol();
    const threadId = ThreadId.make("thread");
    const exchange = (kind: "start" | "next" | "stop") =>
      broker.exchange(phone, { threadId, lease: "local", kind });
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

it.effect("disconnect invalidates an in-flight action even if the same phone reconnects", () =>
  Effect.gen(function* () {
    const broker = makePhoneControl();
    const phone = Symbol();
    const threadId = ThreadId.make("thread");
    const input = { threadId, lease: "local" };
    yield* broker.exchange(phone, { ...input, kind: "start" });
    const waiting = yield* Effect.forkChild(broker.exchange(phone, { ...input, kind: "next" }), {
      startImmediately: true,
    });
    const action = yield* Effect.forkChild(
      broker.request(threadId, { action: "back", snapshot: "s" }),
    );
    const command = yield* Fiber.join(waiting);
    yield* broker.disconnect(phone);
    expect((yield* Fiber.join(action)).message).toContain("unknown");
    const reply = { id: command.request!.id, message: "done" };
    expect(yield* broker.exchange(Symbol(), { ...input, kind: "next", reply })).toEqual({
      state: "closed",
    });
  }),
);

it.effect(
  "keeps an actively polling phone alive past two minutes and expires abandoned leases",
  () =>
    Effect.gen(function* () {
      const broker = makePhoneControl();
      const phone = Symbol();
      const threadId = ThreadId.make("thread");
      const input = { threadId, lease: "local" };
      expect(yield* broker.exchange(phone, { ...input, kind: "start" })).toEqual({
        state: "ready",
      });
      for (let i = 0; i < 20; i++) {
        const poll = yield* Effect.forkChild(broker.exchange(phone, { ...input, kind: "next" }), {
          startImmediately: true,
        });
        yield* TestClock.adjust("8 seconds");
        expect(yield* Fiber.join(poll)).toEqual({ state: "ready" });
      }
      const livePoll = yield* Effect.forkChild(broker.exchange(phone, { ...input, kind: "next" }), {
        startImmediately: true,
      });
      const status = yield* Effect.forkChild(broker.request(threadId, { action: "status" }));
      expect((yield* Fiber.join(livePoll)).request?.action).toBe("status");
      yield* broker.exchange(phone, { ...input, kind: "stop" });
      expect((yield* Fiber.join(status)).message).toContain("unknown");

      expect(yield* broker.exchange(phone, { ...input, kind: "start" })).toEqual({
        state: "ready",
      });
      yield* TestClock.adjust("46 seconds");
      expect(yield* broker.request(threadId, { action: "status" })).toEqual({
        message: "Screen access is off. Share app access with this thread.",
      });
    }),
);

it.effect("separates screen leases from media and message leases, including legacy phones", () =>
  Effect.gen(function* () {
    const broker = makePhoneControl();
    const phone = Symbol();
    const threadId = ThreadId.make("thread");
    const start = { threadId, lease: "legacy", kind: "start" } as const;
    yield* broker.exchange(phone, start);
    expect((yield* broker.request(threadId, { action: "messages_read" })).message).toContain(
      "1137",
    );
    yield* broker.disconnect(phone);
    const assistant = { ...start, lease: "music", assistant: true };
    yield* broker.exchange(phone, assistant);
    expect((yield* broker.request(threadId, { action: "snapshot" })).message).toContain("off");
    const invalid = yield* broker.request(threadId, {
      action: "reply_send",
      handle: "stale",
      token: "unused",
    });
    expect(invalid.message).toContain("token alone");
    const waiting = yield* Effect.forkChild(
      broker.exchange(phone, { ...assistant, kind: "next" }),
      {
        startImmediately: true,
      },
    );
    const result = yield* Effect.forkChild(broker.request(threadId, { action: "media_status" }));
    expect((yield* Fiber.join(waiting)).request?.action).toBe("media_status");
    yield* broker.disconnect(phone);
    expect((yield* Fiber.join(result)).message).toContain("unknown");
  }),
);

it.effect("shares both permissions with one client and revokes each independently", () =>
  Effect.gen(function* () {
    const broker = makePhoneControl();
    const phone = Symbol();
    const threadId = ThreadId.make("shared");
    const screen = { threadId, lease: "screen", kind: "start" } as const;
    const media = { ...screen, assistant: true, lease: "media" };
    expect((yield* broker.exchange(phone, screen)).state).toBe("ready");
    expect((yield* broker.exchange(Symbol(), media)).state).toBe("closed");
    expect((yield* broker.exchange(phone, media)).state).toBe("ready");
    const apps = yield* Effect.forkChild(broker.exchange(phone, { ...screen, kind: "next" }), {
      startImmediately: true,
    });
    const music = yield* Effect.forkChild(broker.exchange(phone, { ...media, kind: "next" }), {
      startImmediately: true,
    });
    yield* broker.request(threadId, { action: "stop_screen" });
    expect((yield* Fiber.join(apps)).state).toBe("closed");
    expect((yield* broker.request(threadId, { action: "snapshot" })).message).toContain(
      "Screen access",
    );
    const track = yield* Effect.forkChild(broker.request(threadId, { action: "media_next" }));
    expect((yield* Fiber.join(music)).request?.action).toBe("media_next");
    yield* broker.request(threadId, { action: "stop_assistant" });
    expect((yield* Fiber.join(track)).message).toContain("unknown");
    expect((yield* broker.request(threadId, { action: "media_next" })).message).toContain(
      "Media and messages",
    );
    yield* broker.exchange(phone, screen);
    yield* broker.exchange(phone, media);
    yield* broker.request(threadId, { action: "stop" });
    for (const grant of [screen, media]) {
      expect((yield* broker.exchange(phone, { ...grant, kind: "next" })).state).toBe("closed");
    }
  }),
);

it.effect("consumes rejected sends and never carries reply approval across connections", () =>
  Effect.gen(function* () {
    const broker = makePhoneControl();
    const threadId = ThreadId.make("approval");
    const start = { threadId, assistant: true, lease: "media", kind: "start" } as const;
    const send = { action: "reply_send", token: "once" } as const;
    const phone = Symbol();
    yield* broker.exchange(phone, start);
    const poll = { ...start, kind: "next" } as const;
    let waiting = yield* Effect.forkChild(broker.exchange(phone, poll), { startImmediately: true });
    const prepare = { action: "reply_prepare", handle: "sample" } as const;
    const unused = { ...prepare, handle: "unused" };
    const deliver = Effect.fnUntraced(function* (action: PhoneAction) {
      const result = yield* Effect.forkChild(broker.request(threadId, action));
      const { request } = yield* Fiber.join(waiting);
      waiting = yield* Effect.forkChild(
        broker.exchange(phone, {
          ...poll,
          reply: { id: request!.id, message: "received" },
        }),
        { startImmediately: true },
      );
      yield* Fiber.join(result);
    });
    yield* deliver({ action: "messages_read" });
    yield* deliver(prepare);
    expect((yield* broker.request(threadId, { ...send, handle: "extra" })).message).toContain(
      "token alone",
    );
    expect((yield* broker.request(threadId, unused)).message).toContain("Expired handle");
    expect((yield* broker.request(threadId, send)).message).toContain("Expired token");
    yield* deliver({ action: "messages_read" });
    yield* deliver(prepare);
    yield* deliver({ ...send, token: "wrong" });
    expect((yield* broker.request(threadId, unused)).message).toContain("Expired handle");
    yield* deliver({ action: "messages_read" });
    yield* deliver(prepare);
    yield* broker.disconnect(phone);
    yield* Fiber.join(waiting);
    const replacement = Symbol();
    yield* broker.exchange(replacement, start);
    expect((yield* broker.request(threadId, send)).message).toContain("Expired");
    yield* broker.disconnect(replacement);
  }),
);
