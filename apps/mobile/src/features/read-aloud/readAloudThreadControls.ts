import type { ScopedThreadRef } from "@t3tools/contracts";

import type { ReadAloudSessionState } from "./readAloudSession";

type Action = "toggle" | "play" | "pause" | "previous" | "next";
type SessionControls = Record<Action, () => void> & {
  getSnapshot(): ReadAloudSessionState;
};

type ControlsSnapshot = {
  readonly ref: ScopedThreadRef;
  readonly state: ReadAloudSessionState;
  invoke(action: Action): void;
};

export function readAloudEnabled(state: ReadAloudSessionState) {
  const { kind } = state.controller;
  return kind === "starting" || kind === "pending" || kind === "active";
}

export function sameReadAloudThread(a: ScopedThreadRef, b: ScopedThreadRef) {
  return a.environmentId === b.environmentId && a.threadId === b.threadId;
}

export type ReadAloudThreadControls = ReturnType<typeof createReadAloudThreadControls>;

export function createReadAloudThreadControls() {
  let snapshot: ControlsSnapshot | null = null;
  let owner: object | null = null;
  const listeners = new Set<() => void>();

  const publish = (next: ControlsSnapshot | null) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    bind(
      ref: ScopedThreadRef,
      session: SessionControls,
      isFocused: () => boolean,
      canOperate: () => boolean,
    ) {
      const token = {};
      owner = token;
      let publishedState: ReadAloudSessionState | undefined;
      const refresh = () => {
        if (owner !== token) return;
        const state = session.getSnapshot();
        if (state === publishedState) return;
        publishedState = state;
        const view: ControlsSnapshot = {
          ref,
          state,
          invoke(action) {
            // An action can outlive its render, including an off/on cycle on the same thread.
            if (owner !== token || snapshot !== view || !isFocused()) return;
            if (!(action === "toggle" && readAloudEnabled(state)) && !canOperate()) return;
            session[action]();
          },
        };
        publish(view);
      };
      refresh();
      return {
        refresh,
        detach() {
          if (owner !== token) return;
          owner = null;
          publish(null);
        },
      };
    },
  };
}
