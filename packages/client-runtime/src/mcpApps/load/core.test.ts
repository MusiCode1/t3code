import { describe, expect, it } from "vite-plus/test";

import {
  mcpAppAssetOutcome,
  mcpAppLoadScopeKey,
  newMcpAppLoadAttempt,
  replaceMcpAppLoadAttempt,
  updateMcpAppLoadAttempt,
} from "./core.ts";

describe("saved MCP app load attempts", () => {
  it("distinguishes URL issuance failures from a missing proof", () => {
    expect(mcpAppAssetOutcome({ _tag: "Failure", reason: "disconnected" })).toBe("disconnected");
    expect(mcpAppAssetOutcome({ _tag: "Failure", reason: "missing-file-access" })).toBe("denied");
    expect(mcpAppAssetOutcome({ _tag: "Success", url: "https://example.test/fixture" })).toBe(
      "proof",
    );
  });

  it("preserves the first specific failure and discards the old document", () => {
    const current = newMcpAppLoadAttempt("first");
    const document = { url: "https://example.test/fixture", proof: "proof" };
    const accepted = updateMcpAppLoadAttempt(current, current.id, document);
    const denied = updateMcpAppLoadAttempt(accepted, current.id, "denied");
    expect(denied.document).toBeNull();
    expect(updateMcpAppLoadAttempt(denied, current.id, "load")).toBe(denied);
    expect(updateMcpAppLoadAttempt(denied, current.id, "link-timeout")).toBe(denied);
  });

  it("retries once, pins the stored revision, and ignores old events", () => {
    const first = newMcpAppLoadAttempt("first");
    const failed = updateMcpAppLoadAttempt(first, "first", "link");
    const next = newMcpAppLoadAttempt("second", "saved-revision", "new-secret");
    const retried = replaceMcpAppLoadAttempt(failed, "first", next, true);
    expect(retried.replayRevision).toBe("saved-revision");
    expect(retried.actionsEnabled).toBe(false);
    expect(retried.relaySecret).toBe("new-secret");
    expect(replaceMcpAppLoadAttempt(retried, "first", newMcpAppLoadAttempt("third"), true)).toBe(
      next,
    );
    expect(updateMcpAppLoadAttempt(retried, "first", "navigated")).toBe(next);
    expect(
      updateMcpAppLoadAttempt(retried, "first", {
        url: "https://example.test/old",
        proof: "old-proof",
      }),
    ).toBe(next);
    expect(updateMcpAppLoadAttempt(retried, "second", "enable")).toBe(next);
    const initialized = updateMcpAppLoadAttempt(retried, "second", "initialized");
    expect(updateMcpAppLoadAttempt(initialized, "second", "enable").actionsEnabled).toBe(true);
  });

  it("does not share a document key across environments or source threads", () => {
    const scope = {
      environmentId: "one",
      threadId: "origin",
      conversationThreadId: "conversation",
      itemId: "item",
      app: {
        attachmentId: "asset",
        server: "Fixture",
        tool: "show",
        resourceUri: "ui://fixture/app",
      },
    };
    expect(mcpAppLoadScopeKey(scope)).not.toBe(
      mcpAppLoadScopeKey({ ...scope, environmentId: "two" }),
    );
    expect(mcpAppLoadScopeKey(scope)).not.toBe(mcpAppLoadScopeKey({ ...scope, threadId: "other" }));
  });
});
