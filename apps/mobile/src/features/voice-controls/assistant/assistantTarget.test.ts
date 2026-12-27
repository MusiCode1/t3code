import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  assistantEnvironmentStatus,
  assistantLauncherStatus,
  sameAssistantTarget,
  selectAssistantTarget,
} from "./assistantTarget";

const threadId = ThreadId.make("same-thread-id");
const first = { environmentId: EnvironmentId.make("first"), threadId, title: "Conversation" };
const second = { environmentId: EnvironmentId.make("second"), threadId, title: "Conversation" };

describe("Android assistant target", () => {
  it("uses the complete scoped reference even when titles and thread IDs collide", () => {
    expect(selectAssistantTarget([first, second], second)).toEqual(second);
    expect(sameAssistantTarget(first, second)).toBe(false);
  });

  it("requires a fresh choice when the pin is absent from the authorized targets", () => {
    expect(selectAssistantTarget([first], second)).toBeUndefined();
    expect(selectAssistantTarget([first], null)).toBeUndefined();
  });

  it("keeps ready rows visible while a separate pinned conversation reconnects", () => {
    const statuses = new Map([
      [first.environmentId, "ready"],
      [second.environmentId, "loading"],
    ] as const);
    expect(assistantLauncherStatus(true, statuses, true)).toBe("targets");
    expect(selectAssistantTarget([first], second)).toBeUndefined();
    expect(selectAssistantTarget([first, second], second)).toBe(second);
    expect(selectAssistantTarget([first, second], first)).toBe(first);
  });
});

it("waits for the connecting pin alongside offline environments and resolves permission changes", () => {
  const preferred = { environmentId: EnvironmentId.make("pin"), threadId: ThreadId.make("thread") };
  const south = EnvironmentId.make("south");
  const north = EnvironmentId.make("north");
  const sample = {
    phase: "connected",
    authorized: true,
    denied: false,
    configured: true,
    synchronized: true,
    failed: false,
  };
  const readiness = (input: Partial<typeof sample>) =>
    assistantEnvironmentStatus({ ...sample, ...input });
  const statuses = (pin: ReturnType<typeof readiness>) =>
    new Map([
      [south, readiness({ phase: "offline" })],
      [north, readiness({ phase: "reconnecting" })],
      [preferred.environmentId, pin],
    ]);
  expect(assistantLauncherStatus(false, new Map(), false)).toBe("loading");
  for (const waiting of [
    { phase: "connecting" },
    { authorized: false },
    { synchronized: false },
    { configured: false },
  ]) {
    expect(assistantLauncherStatus(true, statuses(readiness(waiting)), false)).toBe("loading");
  }
  expect(assistantLauncherStatus(true, statuses(readiness({})), true)).toBe("targets");
  expect(assistantLauncherStatus(true, statuses(readiness({})), false)).toBe("empty");
  expect(
    assistantLauncherStatus(true, statuses(readiness({ authorized: false, denied: true })), false),
  ).toBe("denied");
});
