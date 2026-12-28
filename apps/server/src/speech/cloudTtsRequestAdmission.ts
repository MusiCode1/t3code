import {
  CLOUD_TTS_TIMEOUT_MS,
  CloudTtsInputError,
  CloudTtsUnavailableError,
} from "@t3tools/contracts/cloudTts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

export function createCloudTtsRequestAdmission() {
  const attempts = new Map<string, number>();
  // A native HTTP retry can repeat an already accepted POST after disconnect.
  return Effect.fn("CloudTts.admitRequest")(function* (id: string) {
    const now = yield* Clock.currentTimeMillis;
    for (const [key, expires] of attempts) {
      if (expires > now) break;
      attempts.delete(key);
    }
    if (attempts.has(id)) return yield* new CloudTtsInputError();
    if (attempts.size >= 4096) return yield* new CloudTtsUnavailableError();
    attempts.set(id, now + 2 * CLOUD_TTS_TIMEOUT_MS);
  });
}
