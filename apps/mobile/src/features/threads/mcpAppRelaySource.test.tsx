import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  newMcpAppLoadAttempt,
  updateMcpAppLoadAttempt,
} from "@t3tools/client-runtime/mcp-app-load/core";

const fixture = vi.hoisted(() => ({
  connections: new Map<string, string>(),
  cookies: vi.fn<(url: string) => Promise<boolean>>(),
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Replaces the environment and gateway boundaries, leaving the relay and cookie hook real.
vi.mock("../../state/session", () => ({
  usePreparedConnection: (environmentId: string | null) => {
    const httpBaseUrl = environmentId === null ? undefined : fixture.connections.get(environmentId);
    return httpBaseUrl === undefined ? { _tag: "None" } : { _tag: "Some", value: { httpBaseUrl } };
  },
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Fake only native cookie I/O to control its asynchronous result.
vi.mock("../../lib/gateway", () => ({ gatewayAuth: { cookies: fixture.cookies } }));

import { mcpAppAccessOrigin, useMcpAppRelaySource } from "./mcpAppRelaySource";

const primary = EnvironmentId.make("primary");
const secondary = EnvironmentId.make("secondary");
const origin = "https://primary.test";
const otherOrigin = "https://secondary.test";

function documentAttempt(id: string, documentOrigin = origin, replayRevision?: string) {
  return updateMcpAppLoadAttempt(newMcpAppLoadAttempt(id, replayRevision, `relay-${id}`), id, {
    url: `${documentOrigin}/api/assets/test?signature=synthetic`,
    proof: `document-proof-${id}`,
  });
}

function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  fixture.connections.set(primary, `${origin}/prefix`);
  fixture.connections.set(secondary, otherOrigin);
  const root = createRoot(document.createElement("div"));
  let latest!: ReturnType<typeof useMcpAppRelaySource>;
  function Row(props: {
    environmentId: EnvironmentId;
    attempt: ReturnType<typeof documentAttempt>;
    active: boolean;
    android: boolean;
  }) {
    latest = useMcpAppRelaySource(
      props.environmentId,
      props.attempt,
      props.active,
      "",
      props.android,
    );
    return null;
  }
  return {
    current: () => latest,
    render: (
      attempt: ReturnType<typeof documentAttempt>,
      environmentId = primary,
      active = true,
      android = true,
    ) =>
      act(() =>
        root.render(<Row key={environmentId} {...{ environmentId, attempt, active, android }} />),
      ),
    dispose: () => act(() => root.unmount()),
  };
}

afterEach(() => {
  fixture.cookies.mockReset();
  fixture.connections.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("uses the prepared HTTPS origin only for an exact match", () => {
  expect(mcpAppAccessOrigin(`${origin}:443/route`, `${origin}/api/assets/doc`)).toBe(origin);
  for (const assetUrl of [
    "https://other.primary.test/api/assets/doc",
    `${origin}:444/api/assets/doc`,
    "http://primary.test/api/assets/doc",
    "https://user:password@primary.test/api/assets/doc",
    `blob:${origin}/123`,
    "/api/assets/doc",
    "not-a-url",
  ]) {
    expect(mcpAppAccessOrigin(origin, assetUrl)).toBeUndefined();
  }
  expect(
    mcpAppAccessOrigin("http://primary.test", "http://primary.test/api/assets/doc"),
  ).toBeUndefined();
  expect(mcpAppAccessOrigin("https://user@primary.test", origin)).toBeUndefined();
  expect(mcpAppAccessOrigin(null, origin)).toBeUndefined();
});

describe("MCP app Android relay source", () => {
  it("mounts the trusted relay only after Access preparation and preserves replay isolation", async () => {
    const cookie = Promise.withResolvers<boolean>();
    fixture.cookies.mockReturnValueOnce(cookie.promise);
    const view = setup();
    try {
      await view.render(documentAttempt("one", origin, "saved"));
      expect(fixture.cookies.mock.calls).toEqual([[origin]]);
      expect(view.current()).toEqual({ cookie: "pending", source: null, failure: null });
      await act(() => cookie.resolve(true));
      const { source } = view.current();
      expect(source?.baseUrl).toBe(`${origin}/`);
      expect(source?.html).toContain('"allow-scripts allow-forms"');
      expect(source?.html).not.toContain("allow-same-origin");
      expect(source?.html).toContain("actions=false");
      expect(source?.html).toContain("document-proof-one");
      expect(source?.html).not.toContain("CF_Authorization");
    } finally {
      await view.dispose();
    }
  });

  it("leaves unprotected and mismatched routes and iOS on the isolated source", async () => {
    fixture.cookies.mockResolvedValue(false);
    const view = setup();
    try {
      await view.render(documentAttempt("direct"));
      expect(view.current().source?.baseUrl).toBeUndefined();
      expect(view.current().source?.html).toBeDefined();
      await view.render(documentAttempt("mismatched", otherOrigin));
      expect(view.current().source?.baseUrl).toBeUndefined();
      expect(view.current().source?.html).toBeDefined();
      await view.render(documentAttempt("ios", otherOrigin), secondary, true, false);
      expect(view.current().source?.baseUrl).toBeUndefined();
      expect(view.current().source?.html).toBeDefined();
      expect(fixture.cookies.mock.calls).toEqual([[origin]]);
    } finally {
      await view.dispose();
    }
  });

  it("allows a retry after failure and rejects late results from replaced documents", async () => {
    const waiting = Promise.withResolvers<boolean>();
    const retry = Promise.withResolvers<boolean>();
    fixture.cookies
      .mockRejectedValueOnce(new Error("cookie store unavailable"))
      .mockReturnValueOnce(waiting.promise)
      .mockReturnValueOnce(retry.promise);
    const view = setup();
    try {
      await view.render(documentAttempt("failed"));
      expect(view.current()).toEqual({
        cookie: "failed",
        source: null,
        failure: "access-cookie-failed",
      });
      await view.render(documentAttempt("replaced", origin, "saved"));
      await view.render(documentAttempt("retry", origin, "saved"));
      await act(() => waiting.resolve(true));
      expect(view.current().source).toBeNull();
      await act(() => retry.resolve(true));
      expect(view.current().source?.html).toContain("document-proof-retry");
      expect(view.current().source?.html).not.toContain("document-proof-replaced");
      expect(fixture.cookies.mock.calls).toEqual([[origin], [origin], [origin]]);
    } finally {
      await view.dispose();
    }
  });

  it("cancels the old route on address changes and never uses it in another environment", async () => {
    const previous = Promise.withResolvers<boolean>();
    const next = Promise.withResolvers<boolean>();
    fixture.cookies.mockReturnValueOnce(previous.promise).mockReturnValueOnce(next.promise);
    const view = setup();
    const attempt = documentAttempt("previous");
    try {
      await view.render(attempt);
      fixture.connections.set(primary, otherOrigin);
      await view.render(attempt);
      expect(view.current()).toEqual({ cookie: "direct", failure: "disconnected", source: null });
      await view.render(documentAttempt("next", otherOrigin), secondary);
      await act(() => previous.resolve(true));
      expect(view.current().source).toBeNull();
      await act(() => next.resolve(true));
      expect(view.current().source?.baseUrl).toBe(`${otherOrigin}/`);
      expect(fixture.cookies.mock.calls).toEqual([[origin], [otherOrigin]]);
    } finally {
      await view.dispose();
    }
  });

  it("finishes a stalled preparation and ignores completion after the deadline", async () => {
    vi.useFakeTimers();
    const cookie = Promise.withResolvers<boolean>();
    fixture.cookies.mockReturnValueOnce(cookie.promise);
    const view = setup();
    try {
      await view.render(documentAttempt("timeout"));
      await act(() => vi.advanceTimersByTime(15_000));
      expect(view.current()).toEqual({
        cookie: "failed",
        failure: "access-cookie-failed",
        source: null,
      });
      await act(() => cookie.resolve(true));
      expect(view.current().source).toBeNull();
    } finally {
      await view.dispose();
    }
  });

  it("does not revive an inline document suspended for fullscreen", async () => {
    const inline = Promise.withResolvers<boolean>();
    const fullscreen = Promise.withResolvers<boolean>();
    fixture.cookies.mockReturnValueOnce(inline.promise).mockReturnValueOnce(fullscreen.promise);
    const view = setup();
    const first = documentAttempt("inline", origin, "saved");
    try {
      await view.render(first);
      await view.render(first, primary, false);
      await act(() => inline.resolve(true));
      expect(view.current().source).toBeNull();
      await view.render(documentAttempt("fullscreen", origin, "saved"));
      expect(view.current().source).toBeNull();
      await act(() => fullscreen.resolve(true));
      expect(view.current().source?.html).toContain("document-proof-fullscreen");
      expect(view.current().source?.html).toContain("actions=false");
      expect(fixture.cookies.mock.calls).toEqual([[origin], [origin]]);
    } finally {
      await view.dispose();
    }
  });
});
