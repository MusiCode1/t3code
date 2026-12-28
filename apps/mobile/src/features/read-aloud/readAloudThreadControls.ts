import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import type { ReadAloudSessionState } from "./readAloudSession";

type Action =
  | "holdForManual"
  | "toggle"
  | "retry"
  | "disable"
  | "stopCurrent"
  | "play"
  | "pause"
  | "previous"
  | "next";
type SessionControls = Record<Exclude<Action, "toggle" | "holdForManual">, () => void> & {
  toggle(held?: boolean): void;
  suspendForRecording(): Promise<boolean>;
  resumeAfterRecording(): Promise<void>;
  getSnapshot(): ReadAloudSessionState;
};

type ControlsSnapshot = {
  readonly ref: ScopedThreadRef;
  readonly state: ReadAloudSessionState;
  invoke(action: Action): void;
  suspendForRecording(): Promise<boolean>;
  resumeAfterRecording(): Promise<void>;
};

export function readAloudEnabled(state: ReadAloudSessionState) {
  const { kind } = state.controller;
  return kind === "starting" || kind === "pending" || kind === "active";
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
            if (
              action !== "disable" &&
              !(action === "toggle" && readAloudEnabled(state)) &&
              !canOperate()
            )
              return;
            if (action === "holdForManual") {
              if (!readAloudEnabled(state)) session.toggle(true);
            } else {
              session[action]();
            }
          },
          suspendForRecording: () =>
            owner === token && isFocused() && canOperate()
              ? session.suspendForRecording()
              : Promise.resolve(false),
          resumeAfterRecording: () =>
            owner === token && isFocused() && canOperate()
              ? session.resumeAfterRecording()
              : Promise.resolve(),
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
