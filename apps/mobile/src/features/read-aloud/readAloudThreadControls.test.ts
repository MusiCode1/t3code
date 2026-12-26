import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { createReadAloudThreadControls } from "./readAloudThreadControls";

it("rejects controls from a replaced route or after its authorization is revoked", async () => {
  const ref = { environmentId: EnvironmentId.make("host"), threadId: ThreadId.make("thread") };
  const controls = createReadAloudThreadControls();
  const session = {
    getSnapshot: () => ({ controller: { kind: "off" } as const, failure: null, playback: null }),
    toggle: vi.fn(),
    retry: vi.fn(),
    disable: vi.fn(),
    stopCurrent: vi.fn(),
    play: vi.fn(),
    pause: vi.fn(),
    previous: vi.fn(),
    next: vi.fn(),
    suspendForRecording: vi.fn(async () => true),
    resumeAfterRecording: vi.fn(async () => {}),
  };
  const first = controls.bind(
    ref,
    session,
    () => true,
    () => true,
  );
  const old = controls.getSnapshot()!;
  let permitted = true;
  const second = controls.bind(
    ref,
    session,
    () => true,
    () => permitted,
  );
  first.detach();

  old.invoke("toggle");
  expect(await old.suspendForRecording()).toBe(false);
  expect(session.toggle).not.toHaveBeenCalled();

  const current = controls.getSnapshot()!;
  current.invoke("toggle");
  expect(session.toggle).toHaveBeenCalledOnce();
  permitted = false;
  current.invoke("retry");
  expect(session.retry).not.toHaveBeenCalled();
  expect(await current.suspendForRecording()).toBe(false);
  current.invoke("disable");
  expect(session.disable).toHaveBeenCalledOnce();
  second.detach();
  expect(controls.getSnapshot()).toBeNull();
});
