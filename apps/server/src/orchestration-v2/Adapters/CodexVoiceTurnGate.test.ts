import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { makeCodexVoiceTurnGate } from "./CodexVoiceTurnGate.ts";

const turn = { nativeThreadId: "native-thread", nativeTurnId: "turn" };

it.effect("lets early approval wait while preserving the order of native notifications", () =>
  Effect.gen(function* () {
    const gate = makeCodexVoiceTurnGate(yield* Effect.scope);
    const registration = yield* Deferred.make<void>();
    const terminal = yield* Deferred.make<void>();
    const delivered = yield* Ref.make<ReadonlyArray<string>>([]);
    const record = (name: string) => Ref.update(delivered, (items) => [...items, name]);

    expect(
      yield* gate.begin({
        ...turn,
        adopt: () =>
          Deferred.await(registration).pipe(Effect.andThen(record("registered")), Effect.as(true)),
        reject: record("rejected"),
      }),
    ).toBe(true);
    const approval = yield* gate
      .awaitRegistration(turn.nativeTurnId)
      .pipe(Effect.andThen(record("approval-ready")), Effect.forkScoped);
    yield* gate.route({ ...turn, deliver: record("first") });
    yield* gate.route({
      ...turn,
      deliver: record("handoff"),
      evidence: { id: "input", text: "count files" },
    });
    yield* gate.route({
      ...turn,
      deliver: record("terminal").pipe(Effect.andThen(Deferred.succeed(terminal, undefined))),
    });
    expect(yield* Ref.get(delivered)).toEqual([]);

    yield* Deferred.succeed(registration, undefined);
    yield* Deferred.await(terminal);
    yield* Fiber.join(approval);
    const events = yield* Ref.get(delivered);
    expect(events.filter((event) => event !== "approval-ready")).toEqual([
      "registered",
      "first",
      "handoff",
      "terminal",
    ]);
    expect(events.indexOf("approval-ready")).toBeGreaterThan(events.indexOf("registered"));
  }),
);

it.effect(
  "hands the native turn back to a waiting text run when turn/start acknowledges that ID",
  () =>
    Effect.gen(function* () {
      const gate = makeCodexVoiceTurnGate(yield* Effect.scope);
      const delivered = yield* Deferred.make<void>();
      const registered = yield* Ref.make(false);
      const textStartDone = yield* Deferred.make<void>();
      yield* gate.begin({
        ...turn,
        textStartDone,
        adopt: () => Effect.die("unexpected voice adoption"),
        reject: Effect.die("unexpected rejection"),
      });
      yield* gate.route({
        ...turn,
        deliver: Deferred.succeed(delivered, undefined).pipe(Effect.asVoid),
        terminal: true,
      });
      yield* TestClock.adjust("5 seconds");
      expect(yield* gate.claimText(turn.nativeTurnId, Ref.set(registered, true))).toBe(true);
      yield* Deferred.await(delivered);
      expect(yield* Ref.get(registered)).toBe(true);
    }),
);

it.effect("expires an unverified root and discards buffered notifications", () =>
  Effect.gen(function* () {
    const gate = makeCodexVoiceTurnGate(yield* Effect.scope);
    const rejected = yield* Deferred.make<void>();
    yield* gate.begin({
      ...turn,
      adopt: () => Effect.die("unexpected voice adoption"),
      reject: Deferred.succeed(rejected, undefined).pipe(Effect.asVoid),
    });
    yield* gate.route({ ...turn, deliver: Effect.die("unverified output escaped") });
    yield* TestClock.adjust("4 seconds");
    yield* Deferred.await(rejected);
  }),
);

it.effect.each([false, true])(
  "bounds a candidate buffer after evidence (committed=%s)",
  (committed) =>
    Effect.gen(function* () {
      const gate = makeCodexVoiceTurnGate(yield* Effect.scope);
      const entered = yield* Deferred.make<void>();
      const registration = yield* Deferred.make<void>();
      const terminal = yield* Deferred.make<void>();
      const rejected = yield* Deferred.make<void>();
      yield* gate.begin({
        ...turn,
        adopt: (_item, isCurrent) =>
          Effect.gen(function* () {
            expect(isCurrent()).toBe(true);
            yield* Deferred.succeed(entered, undefined);
            yield* Deferred.await(registration);
            expect(isCurrent()).toBe(false);
            return committed;
          }),
        reject: Deferred.succeed(rejected, undefined).pipe(Effect.asVoid),
      });
      yield* gate.route({
        ...turn,
        deliver: Effect.void,
        evidence: { id: "input", text: "count files" },
      });
      yield* Deferred.await(entered);
      yield* Effect.forEach(Array.from({ length: 256 }), () =>
        gate.route({ ...turn, deliver: Effect.void }),
      );
      yield* gate.route({
        ...turn,
        terminal: true,
        deliver: Deferred.succeed(terminal, undefined).pipe(Effect.asVoid),
      });
      yield* Deferred.succeed(registration, undefined);
      if (committed) {
        yield* Deferred.await(terminal);
        expect(yield* Deferred.isDone(rejected)).toBe(false);
      } else {
        yield* TestClock.adjust("4 seconds");
        yield* Deferred.await(rejected);
        expect(yield* Deferred.isDone(terminal)).toBe(false);
      }
    }),
);
