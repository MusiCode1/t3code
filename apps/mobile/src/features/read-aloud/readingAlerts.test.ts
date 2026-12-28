import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { createReadingAlerts, type AlertReader } from "./readingAlerts";

it("skips the conversation being read and holds other alerts until speech ends", () => {
  const environmentId = EnvironmentId.make("environment");
  const heard = { environmentId, threadId: ThreadId.make("heard") };
  const other = { environmentId, threadId: ThreadId.make("other") };
  let reader: AlertReader = { listening: heard, speaking: true };
  const waiting: Array<() => void> = [];
  const shown: string[] = [];
  const deliver = createReadingAlerts({
    reader: () => reader,
    later: (callback) => waiting.push(callback),
  });

  deliver(heard, () => shown.push("heard"));
  deliver(other, () => shown.push("other"));
  expect([shown, waiting.length]).toEqual([[], 1]);
  waiting.shift()?.();
  expect([shown, waiting.length]).toEqual([[], 1]);

  reader = { listening: heard, speaking: false };
  waiting.shift()?.();
  expect([shown, waiting.length]).toEqual([["other"], 0]);
  reader = { listening: null, speaking: false };
  deliver(heard, () => shown.push("heard"));
  expect(shown).toEqual(["other", "heard"]);
});
