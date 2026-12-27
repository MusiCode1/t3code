import { resolveAssistantProjectStatus } from "./assistantProjectThread";
import { describe, expect, it } from "vite-plus/test";

import {
  ASSISTANT_RECENT_WINDOW_MS,
  assistantStartsFresh,
  externalMode,
  pickAssistantProjectThread,
  type AssistantProjectThreadCandidate,
} from "@t3tools/client-runtime/assistant-launch";

const project = { environmentId: "env-1", projectId: "proj-personal" };
const nowMs = Date.parse("2026-12-25T20:00:00.000Z");

function makeThread(
  overrides: Partial<AssistantProjectThreadCandidate> & { readonly id: string },
): AssistantProjectThreadCandidate {
  return {
    environmentId: project.environmentId,
    projectId: project.projectId,
    title: "Weekly errands",
    createdAt: "2026-12-25T18:00:00.000Z",
    latestUserAuthoredMessageAt: null,
    ...overrides,
  };
}

describe("assistantProjectThread", () => {
  it("continues the most recent user-authored thread within 30 minutes", () => {
    const older = makeThread({
      id: "t-older",
      latestUserAuthoredMessageAt: "2026-12-25T19:40:00.000Z",
    });
    const newer = makeThread({
      id: "t-newer",
      latestUserAuthoredMessageAt: "2026-12-25T19:52:00.000Z",
    });
    const automation = makeThread({
      id: "t-auto",
      title: "Scheduled check",
      createdAt: "2026-12-25T19:59:00.000Z",
      latestUserAuthoredMessageAt: null,
    });

    const result = pickAssistantProjectThread({
      project,
      threads: [older, newer, automation],
      nowMs,
    });
    expect(result).toEqual({ kind: "existing", thread: newer, reason: "recent" });
  });

  it("ignores threads older than 30 minutes and reuses an unused empty New thread", () => {
    const stale = makeThread({
      id: "t-stale",
      latestUserAuthoredMessageAt: new Date(
        nowMs - ASSISTANT_RECENT_WINDOW_MS - 60_000,
      ).toISOString(),
    });
    const empty = makeThread({
      id: "t-empty",
      title: "New thread",
      createdAt: "2026-12-25T19:00:00.000Z",
      latestUserAuthoredMessageAt: null,
    });

    const result = pickAssistantProjectThread({
      project,
      threads: [stale, empty],
      nowMs,
    });
    expect(result).toEqual({ kind: "existing", thread: empty, reason: "empty" });
  });

  it("does not mistake an automation-only thread for a reusable empty thread", () => {
    const automation = makeThread({
      id: "t-auto",
      title: "Nightly backup report",
      createdAt: "2026-12-25T19:59:00.000Z",
      latestUserAuthoredMessageAt: null,
    });

    const result = pickAssistantProjectThread({
      project,
      threads: [automation],
      nowMs,
    });
    expect(result).toEqual({ kind: "create" });
  });

  it("skips archived, deleted, delegated, and other-project threads", () => {
    const threads = [
      makeThread({
        id: "t-archived",
        archivedAt: "2026-12-25T19:55:00.000Z",
        latestUserAuthoredMessageAt: "2026-12-25T19:55:00.000Z",
      }),
      makeThread({
        id: "t-deleted",
        deletedAt: "2026-12-25T19:55:00.000Z",
        latestUserAuthoredMessageAt: "2026-12-25T19:55:00.000Z",
      }),
      makeThread({
        id: "t-subagent",
        delegatedFrom: { threadId: "parent" },
        latestUserAuthoredMessageAt: "2026-12-25T19:55:00.000Z",
      }),
      makeThread({
        id: "t-other",
        projectId: "proj-other",
        latestUserAuthoredMessageAt: "2026-12-25T19:59:00.000Z",
      }),
    ];

    expect(pickAssistantProjectThread({ project, threads, nowMs })).toEqual({ kind: "create" });
  });

  it("resolves project availability statuses cleanly", () => {
    expect(
      resolveAssistantProjectStatus({
        catalogReady: false,
        environmentStatus: undefined,
        projectExists: false,
        canRead: false,
      }),
    ).toBe("loading");
    expect(
      resolveAssistantProjectStatus({
        catalogReady: true,
        environmentStatus: "offline",
        projectExists: true,
        canRead: true,
      }),
    ).toBe("offline");
    expect(
      resolveAssistantProjectStatus({
        catalogReady: true,
        environmentStatus: "ready",
        projectExists: false,
        canRead: true,
      }),
    ).toBe("missing");
    expect(
      resolveAssistantProjectStatus({
        catalogReady: true,
        environmentStatus: "ready",
        projectExists: true,
        canRead: true,
      }),
    ).toBe("ready");
  });
});

it("skips recent conversations and never repurposes an incompatible or previously run thread", () => {
  const threads = [
    makeThread({ id: "recent", latestUserAuthoredMessageAt: new Date(nowMs).toISOString() }),
    makeThread({ id: "wrong", title: "New thread" }),
    makeThread({ id: "with-items", title: "New thread", itemCount: 1 }),
    makeThread({ id: "used", title: "New thread", latestRun: { runId: "run" } }),
  ];
  const input = {
    project,
    threads,
    nowMs,
    newThread: true,
    reuseEmpty: (thread: AssistantProjectThreadCandidate) => thread.id !== "wrong",
  };
  expect(pickAssistantProjectThread(input)).toEqual({ kind: "create" });
  const empty = makeThread({ id: "right", title: "New thread" });
  expect(pickAssistantProjectThread({ ...input, threads: [...threads, empty] })).toEqual({
    kind: "existing",
    thread: empty,
    reason: "empty",
  });
});

it("requires explicit opt-in and a recognized mode", () => {
  for (const value of [undefined, null, true, "", "LIVE", "unknown"])
    expect(externalMode(value, true)).toBeNull();
  for (const value of ["record", "live", "default"]) expect(externalMode(value, false)).toBeNull();
  expect(externalMode("default", true)).toBe("record");
  expect(externalMode("default", true, "live")).toBe("live");
  expect(externalMode("record", true, "live")).toBe("record");
  expect(externalMode("live", true)).toBe("live");
});

it("continues by default and isolates every locked launch", () => {
  expect(assistantStartsFresh(undefined, true, false)).toBe(false);
  expect(assistantStartsFresh("recent", true, false)).toBe(false);
  expect(assistantStartsFresh("new", false, false)).toBe(true);
  for (const requested of [false, true]) {
    expect(assistantStartsFresh("caller", requested, false)).toBe(requested);
    expect(assistantStartsFresh("recent", requested, true)).toBe(true);
  }
});
