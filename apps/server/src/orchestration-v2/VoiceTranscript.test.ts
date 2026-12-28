import { expect, it } from "@effect/vitest";
import { MessageId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import * as VoiceTranscript from "./VoiceTranscript.ts";

const identity = (id: string) => ({
  messageId: MessageId.make(id),
  turnItemId: TurnItemId.make(id),
});

it.effect("matches the latest repeated utterance with punctuation differences only once", () =>
  Effect.gen(function* () {
    const transcript = yield* VoiceTranscript.make;
    const phrase = "Read README.md";
    yield* transcript.persist(phrase, Effect.succeed(identity("conversation")));
    yield* transcript.persist(phrase + ".", Effect.succeed(identity("request")));
    expect(yield* transcript.reconcile(phrase + "?", Effect.succeed, () => true)).toEqual(
      identity("request"),
    );
    expect(yield* transcript.reconcile(phrase, Effect.succeed, () => true)).toBeUndefined();
    yield* transcript.persist(
      phrase + "!",
      Effect.die("the pending handoff already persisted this utterance"),
    );
  }),
);

it.effect("preserves a repeated utterance outside the local matching window", () =>
  Effect.gen(function* () {
    const transcript = yield* VoiceTranscript.make;
    const phrase = "Count the sample files";
    expect(yield* transcript.reconcile(phrase, Effect.succeed, () => true)).toBeUndefined();
    yield* TestClock.adjust("6 seconds");
    yield* transcript.persist(phrase, Effect.succeed(identity("new-utterance")));
    expect(yield* transcript.reconcile(phrase, Effect.succeed, () => true)).toEqual(
      identity("new-utterance"),
    );
  }),
);
