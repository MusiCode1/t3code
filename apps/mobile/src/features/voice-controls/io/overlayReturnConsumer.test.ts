import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

import { overlayReturnAccess } from "../core/overlayReturn";
import { createOverlayReturnConsumer } from "./overlayReturnConsumer";

const ref = {
  environmentId: EnvironmentId.make("server:original"),
  threadId: ThreadId.make("thread"),
};
const other = { ...ref, environmentId: EnvironmentId.make("server:other") };

function harness(access: "ready" | "waiting" | "denied" = "ready") {
  let pending: { id: string; ref: typeof ref; remainingMs: number } | null = {
    id: "1",
    ref,
    remainingMs: 30_000,
  };
  let navigationReady = true;
  let active = true;
  let onReady: (() => void) | undefined;
  let onAccess: (() => void) | undefined;
  const navigate = vi.fn();
  const acknowledged = Promise.withResolvers<string>();
  const acknowledge = vi.fn(async (id: string) => {
    if (pending?.id === id) pending = null;
    acknowledged.resolve(id);
  });
  const peek = vi.fn(async () => pending);
  const consumer = createOverlayReturnConsumer({
    active: () => active,
    ready: () => navigationReady,
    whenReady: (wake) => {
      onReady = wake;
    },
    peek,
    acknowledge,
    access: () => access,
    watchAccess: (_ref, wake) => {
      onAccess = wake;
      return () => {
        onAccess = undefined;
      };
    },
    navigate,
  });
  return {
    consumer,
    navigate,
    peek,
    acknowledge,
    acknowledged: acknowledged.promise,
    setActive: (next: boolean) => {
      active = next;
    },
    setReady(next: boolean) {
      navigationReady = next;
      if (next) onReady?.();
    },
    setAccess(next: typeof access) {
      access = next;
      onAccess?.();
    },
    cancel() {
      pending = null;
      consumer.changed();
    },
  };
}

describe("Android overlay returns", () => {
  it("opens the original environment and thread once for a warm tap", async () => {
    const test = harness();
    test.consumer.changed();
    test.consumer.wake();
    expect(await test.acknowledged).toBe("1");
    expect(test.acknowledge).toHaveBeenCalledExactlyOnceWith("1");
    expect(test.navigate).toHaveBeenCalledExactlyOnceWith(ref);
    test.consumer.dispose();
  });

  it("recovers a request staged before the JS consumer, navigator and scope were ready", async () => {
    const test = harness("waiting");
    test.setActive(false);
    test.setReady(false);
    test.consumer.wake();
    expect(test.peek).not.toHaveBeenCalled();

    test.setActive(true);
    test.consumer.changed();
    expect(test.peek).not.toHaveBeenCalled();
    test.setReady(true);
    await test.peek.mock.results[0]?.value;
    expect(test.navigate).not.toHaveBeenCalled();
    expect(test.acknowledge).not.toHaveBeenCalled();

    test.setAccess("ready");
    expect(await test.acknowledged).toBe("1");
    expect(test.navigate).toHaveBeenCalledExactlyOnceWith(ref);
    test.consumer.dispose();
  });

  it("does not deliver an early peek result after the native session is ended", async () => {
    const test = harness();
    const peek = Promise.withResolvers<Awaited<ReturnType<typeof test.peek>>>();
    const rechecked = Promise.withResolvers<void>();
    test.peek.mockReturnValueOnce(peek.promise).mockImplementationOnce(async () => {
      rechecked.resolve();
      return null;
    });
    test.consumer.wake();
    test.cancel();
    peek.resolve({ id: "1", ref, remainingMs: 30_000 });
    await rechecked.promise;
    expect(test.peek).toHaveBeenCalledTimes(2);
    expect(test.navigate).not.toHaveBeenCalled();
    expect(test.acknowledge).not.toHaveBeenCalled();
    test.consumer.dispose();
  });

  it("drops revoked and missing targets without falling through to a different environment", async () => {
    const test = harness("waiting");
    test.consumer.wake();
    await test.peek.mock.results[0]?.value;
    test.setAccess("denied");
    expect(await test.acknowledged).toBe("1");
    expect(test.acknowledge).toHaveBeenCalledExactlyOnceWith("1");
    expect(test.navigate).not.toHaveBeenCalled();
    expect(
      overlayReturnAccess(ref, {
        catalogReady: true,
        registered: true,
        connected: true,
        authorized: true,
        denied: false,
        synchronized: true,
        thread: other,
      }),
    ).toBe("denied");
    test.consumer.dispose();
  });
});
