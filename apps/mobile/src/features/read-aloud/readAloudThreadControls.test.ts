import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import { messagePlaybackId } from "@t3tools/client-runtime/voice-controls/messagePlayback";
import { createGlobalReadAloud } from "./globalReadAloud";
import type { ReadAloudSessionState } from "./readAloudSession";
import { createReadAloudThreadControls } from "./readAloudThreadControls";

function mockSession() {
  return {
    getSnapshot: () => ({ controller: { kind: "off" } as const, failure: null, playback: null }),
    dispose: vi.fn(),
    enqueueSelection: vi.fn(() => true),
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
}

it("rejects controls from a replaced route or after its authorization is revoked", async () => {
  const ref = { environmentId: EnvironmentId.make("host"), threadId: ThreadId.make("thread") };
  const controls = createReadAloudThreadControls();
  const session = mockSession();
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

it("keeps a reader on blur, reattaches it, and transfers ownership only when another thread starts reading", () => {
  const reader = createGlobalReadAloud();
  const ports = (host: string) => {
    const ref = { environmentId: EnvironmentId.make(host), threadId: ThreadId.make("thread") };
    const session = mockSession();
    const forget = vi.fn();
    const open = vi.fn((changed: () => void) => {
      let state: ReadAloudSessionState = session.getSnapshot();
      return {
        ...session,
        getSnapshot: () => state,
        toggle() {
          state = { ...state, controller: { kind: "active", ref, generation: host } };
          changed();
        },
      };
    });
    return {
      ref,
      session,
      forget,
      open,
      threadTitle: host,
      projectTitle: undefined,
      canOperate: () => true,
      player: {
        subscribe: () => () => {},
        getSnapshot: () => ({ id: null, status: "idle" as const }),
        stop: vi.fn(),
      },
    };
  };
  const first = ports("first");
  const second = ports("second");
  const leave = reader.focus(first);
  const controls = reader.controlsFor(first.ref)!;
  controls.getSnapshot()!.invoke("toggle");
  expect(reader.getBackground()).toBeNull();
  leave();
  expect(reader.getBackground()?.ref).toEqual(first.ref);
  const leaveSecond = reader.focus(second);
  reader.getBackground()!.controls.getSnapshot()!.invoke("pause");
  expect(first.session.pause).toHaveBeenCalledOnce();
  leaveSecond();
  expect(second.session.dispose).toHaveBeenCalledOnce();

  const leaveAgain = reader.focus(first);
  expect(reader.getBackground()).toBeNull();
  expect(reader.controlsFor(first.ref)).toBe(controls);
  expect(first.open).toHaveBeenCalledOnce();
  expect(first.session.dispose).not.toHaveBeenCalled();
  const input = { markdown: "reply", from: null, skipCodeBlocks: true };
  expect(reader.enqueueSelection(second.ref, input)).toBe(false);
  expect(reader.enqueueSelection(first.ref, input)).toBe(true);
  expect(first.session.enqueueSelection).toHaveBeenCalledWith(input);

  leaveAgain();
  const other = ports("other");
  const blur = reader.focus(other);
  reader.controlsFor(other.ref)!.getSnapshot()!.invoke("toggle");
  expect(first.session.dispose).toHaveBeenCalledOnce();
  expect(controls.getSnapshot()).toBeNull();
  blur();
  reader.stop(reader.getBackground()!);
  expect(other.session.dispose).toHaveBeenCalledOnce();
  expect(other.forget).toHaveBeenCalledOnce();
  expect(reader.getSnapshot()).toBeNull();
});

it("keeps a paused one-shot message after Back and releases it on Close", () => {
  const reader = createGlobalReadAloud();
  const ref = { environmentId: EnvironmentId.make("host"), threadId: ThreadId.make("thread") };
  const session = mockSession();
  const id = messagePlaybackId(ref, "message");
  let paused = false;
  let changed = () => {};
  const player = {
    subscribe(listener: () => void) {
      changed = listener;
      return () => {
        changed = () => {};
      };
    },
    getSnapshot: () =>
      paused ? { id, status: "paused" as const } : { id: null, status: "idle" as const },
    stop: vi.fn(),
  };
  const leave = reader.focus({
    ref,
    threadTitle: "Thread",
    projectTitle: undefined,
    player,
    open: () => session,
    forget: vi.fn(),
    canOperate: () => true,
  });
  paused = true;
  changed();
  leave();
  const owner = reader.getBackground()!;
  expect(owner.readingMessage()).toBe(true);
  expect(owner.enabled).toBe(false);
  reader.stop(owner);
  expect(player.stop).toHaveBeenCalledOnce();
  expect(session.dispose).toHaveBeenCalledOnce();
  expect(reader.getBackground()).toBeNull();
});
