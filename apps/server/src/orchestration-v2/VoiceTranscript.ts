import type { VoiceTranscriptIdentity } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

const matchWindowMs = 5_000;
const maxReceipts = 256;
const textKey = (text: string) =>
  text
    .trim()
    .slice(0, 8_000)
    .replace(/[,،.!?…;:。！？]+(?=\s|$)/gu, "")
    .replace(/\s+/gu, " ");

interface Receipt {
  readonly key: string;
  readonly at: number;
}

const prune = (receipts: Array<Receipt>, now: number) => {
  const firstCurrent = receipts.findIndex(({ at }) => now - at <= matchWindowMs);
  receipts.splice(0, firstCurrent === -1 ? receipts.length : firstCurrent);
};

const remember = <T>(receipts: Array<T>, receipt: T) => {
  receipts.push(receipt);
  if (receipts.length > maxReceipts) receipts.shift();
};

// Codex's ordered transcript/done has no item ID to join to a turn item.
export const make = Effect.gen(function* () {
  const lock = yield* Semaphore.make(1);
  const heard: Array<Receipt & { readonly identity: VoiceTranscriptIdentity }> = [];
  const delegated: Array<Receipt> = [];

  const reconcile = <A, E, R>(
    text: string,
    write: (existing: VoiceTranscriptIdentity | undefined) => Effect.Effect<A, E, R>,
    written: (result: A) => boolean,
  ) =>
    lock.withPermit(
      Effect.gen(function* () {
        const at = yield* Clock.currentTimeMillis;
        const key = textKey(text);
        prune(heard, at);
        // Prefer the latest speech when the same phrase was spoken before being delegated.
        const index = heard.findLastIndex((entry) => entry.key === key);
        const result = yield* write(heard[index]?.identity);
        if (!written(result)) return result;
        if (index >= 0) heard.splice(0, index + 1);
        else remember(delegated, { key, at });
        return result;
      }),
    );

  const persist = <E, R>(
    text: string,
    write: Effect.Effect<VoiceTranscriptIdentity | undefined, E, R>,
  ) =>
    lock.withPermit(
      Effect.gen(function* () {
        const at = yield* Clock.currentTimeMillis;
        const key = textKey(text);
        prune(delegated, at);
        const index = delegated.findIndex((entry) => entry.key === key);
        if (index >= 0) {
          delegated.splice(0, index + 1);
          return;
        }
        const identity = yield* write;
        if (identity !== undefined) remember(heard, { key, at, identity });
      }),
    );

  return { reconcile, persist };
});
