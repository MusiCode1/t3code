import type { VoiceTranscriptIdentity } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

const textKey = (text: string) => text.trim().slice(0, 8_000).replace(/\s+/gu, " ");

// Ordered transcript notifications and turn items carry independent identifiers.
// Pair equal utterances within a call, in order, and update the row when delegation arrives second.
export const make = Effect.gen(function* () {
  const lock = yield* Semaphore.make(1);
  const receipts: Array<{ text: string; identity?: VoiceTranscriptIdentity }> = [];

  const remember = (entry: (typeof receipts)[number]) => {
    receipts.push(entry);
    if (receipts.length > 256) receipts.shift();
  };

  const reconcile = <A, E, R>(
    text: string,
    write: (existing: VoiceTranscriptIdentity | undefined) => Effect.Effect<A, E, R>,
    written: (result: A) => boolean,
  ) =>
    lock.withPermit(
      Effect.gen(function* () {
        const key = textKey(text);
        const index = receipts.findIndex(
          (entry) => entry.text === key && entry.identity !== undefined,
        );
        const result = yield* write(receipts[index]?.identity);
        if (!written(result)) return result;
        if (index >= 0) receipts.splice(index, 1);
        else remember({ text: key });
        return result;
      }),
    );

  const persist = <E, R>(
    text: string,
    write: Effect.Effect<VoiceTranscriptIdentity | undefined, E, R>,
  ) =>
    lock.withPermit(
      Effect.gen(function* () {
        const key = textKey(text);
        const index = receipts.findIndex(
          (entry) => entry.text === key && entry.identity === undefined,
        );
        if (index >= 0) {
          receipts.splice(index, 1);
          return;
        }
        const identity = yield* write;
        if (identity !== undefined) remember({ text: key, identity });
      }),
    );

  return { reconcile, persist };
});
