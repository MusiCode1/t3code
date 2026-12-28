import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PhoneExchange } from "@t3tools/contracts/phoneControl";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Layer from "effect/Layer";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { createPhoneSharing } from "./phoneSharingChannels";

const ref = { environmentId: EnvironmentId.make("server"), threadId: ThreadId.make("thread") };
const labels = {
  title: "title",
  stop: "stop",
  phrase: "phrase",
  namedPhrase: "named",
  failed: vi.fn(),
};

afterEach(() => vi.useRealTimers());

function harness() {
  const registry = AtomRegistry.make();
  const runtime = Atom.runtime(Layer.empty);
  let sequence = 0;
  let lease = "";
  let assistantLease = "";
  const access = { connected: true, authorized: true, connection: {} };
  const action = Promise.withResolvers<string>();
  const started = Promise.withResolvers<void>();
  const accepted = Promise.withResolvers<void>();
  const restored = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  const removed = vi.fn();
  const unwatch = vi.fn();
  const listen = vi.fn(() => ({ remove: removed }));
  const stop = vi.fn(async (_id?: string | null) => {});
  const phoneAction = vi.fn(async () => {
    started.resolve();
    return action.promise;
  });
  let starts = 0;
  const exchanges: PhoneExchange[] = [];
  const pair = createPhoneSharing({
    registry,
    runtime,
    id: () => String(++sequence),
    access: () => access,
    duck: () => true,
    watchDuck: () => unwatch,
    listen,
    native: {
      async startPhoneShare(id) {
        lease = id;
        return "started";
      },
      async shareAssistant(id) {
        assistantLease = id;
        return true;
      },
      stopPhoneShare: stop,
      phoneAction,
      phoneShared: async () => true,
      invalidateReplies: async () => {},
      phoneShareState: async () => ({
        accessibilityEnabled: true,
        sharing: true,
        lease,
        assistantLease,
        singleApp: false,
        appPackage: null,
        appLabel: null,
      }),
    },
    async exchange(_ref, input) {
      exchanges.push(input);
      if (input.kind === "stop") stopped.resolve();
      if (input.kind === "start" && !input.assistant && ++starts === 1)
        return { state: "action", request: { id: "original", action: "status" } };
      if (input.kind === "next") {
        if (input.assistant) accepted.resolve();
        else restored.resolve();
        await closed.promise;
      }
      return { state: input.kind === "start" ? "ready" : "closed" };
    },
  });
  return {
    ...pair,
    registry,
    access,
    action,
    started,
    accepted,
    restored,
    closed,
    stopped,
    removed,
    unwatch,
    listen,
    stop,
    phoneAction,
    exchanges,
  };
}

it.each(["screen", "media"] as const)(
  "shares one listener from a cold %s start and only releases the requested channel",
  async (first) => {
    const h = harness();
    const startMedia = async () => {
      await h.media.start(ref, false, labels);
      await h.accepted.promise;
    };
    try {
      expect(h.listen).not.toHaveBeenCalled();
      if (first === "media") await startMedia();
      await h.screen.start(ref);
      await h.started.promise;
      if (first === "screen") await startMedia();
      expect(h.listen).toHaveBeenCalledOnce();
      expect(h.media.getSnapshot().phase).toBe("active");
      await h.screen.stop(ref);
      expect(h.media.getSnapshot().phase).toBe("active");
      expect(h.stop.mock.calls).toEqual([[first === "screen" ? "1" : "2"]]);
      await h.media.stop(ref);
      h.action.resolve("late");
      h.closed.resolve();
      expect(h.exchanges.filter((entry) => entry.reply)).toEqual([]);
    } finally {
      h.registry.dispose();
    }
    expect(h.removed).toHaveBeenCalledOnce();
    expect(h.unwatch).toHaveBeenCalledOnce();
  },
);

it.each(["epoch", "connection"] as const)(
  "drops a late action when the %s changes without replaying it",
  async (change) => {
    const h = harness();
    try {
      await h.screen.start(ref);
      await h.started.promise;
      vi.useFakeTimers();
      if (change === "epoch") h.screen.disconnected(ref);
      else h.access.connection = {};
      h.action.resolve("late");
      await vi.advanceTimersByTimeAsync(1500);
      await h.restored.promise;
      expect(h.phoneAction).toHaveBeenCalledOnce();
      expect(h.exchanges.map((x) => x.kind)).toEqual(["start", "start", "next"]);
      expect(h.exchanges.filter((x) => x.reply)).toEqual([]);
      await h.screen.stop();
      h.closed.resolve();
    } finally {
      h.registry.dispose();
    }
  },
);

it("maps a failed native action to the existing wire reply", async () => {
  const h = harness();
  try {
    await h.screen.start(ref);
    await h.started.promise;
    h.action.reject(new Error("stopped"));
    await h.restored.promise;
    expect(h.exchanges.at(-1)?.reply).toEqual({ id: "original", message: "Stopped" });
    await h.screen.stop();
    h.closed.resolve();
  } finally {
    h.registry.dispose();
  }
});

it("finishes the old screen and media leases before switching targets", async () => {
  const h = harness();
  try {
    await h.screen.start(ref);
    await h.started.promise;
    await h.media.start(ref, false, labels);
    await h.accepted.promise;
    const next = { ...ref, environmentId: EnvironmentId.make("different") };
    await h.screen.start(next);
    await h.restored.promise;
    expect(h.stop.mock.calls).toEqual([["1"], ["2"]]);
    expect(h.exchanges.filter((x) => x.kind !== "next").map((x) => [x.kind, x.lease])).toEqual([
      ["start", "1"],
      ["start", "2"],
      ["stop", "1"],
      ["stop", "2"],
      ["start", "3"],
    ]);
    h.action.resolve("late");
    await h.screen.stop(ref);
    expect(h.screen.getSnapshot()).toMatchObject({ phase: "active", threadRef: next });
    expect(h.media.getSnapshot().phase).toBe("off");
    await h.screen.stop(next);
    h.closed.resolve();
  } finally {
    h.registry.dispose();
  }
});

it("unsubscribes the preference listener and releases a lease closed by the server", async () => {
  const h = harness();
  try {
    await h.media.start(ref, false, labels);
    await h.accepted.promise;
    h.closed.resolve();
    await h.stopped.promise;
    expect(h.media.getSnapshot().phase).toBe("off");
    expect(h.unwatch).toHaveBeenCalledOnce();
    expect(h.stop.mock.calls).toEqual([["1"]]);
    expect(h.exchanges.map((x) => x.kind)).toEqual(["start", "next", "stop"]);
  } finally {
    h.registry.dispose();
  }
});
