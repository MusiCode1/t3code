import type { ReadAloudState } from "@t3tools/client-runtime/read-aloud";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { sameAssistantTarget } from "../voice-controls/assistant/assistantTarget";
import { messageInThread } from "@t3tools/client-runtime/voice-controls/messagePlayback";
import type { createReadAloudSession } from "./readAloudSession";
import type { ReadAloudSelection } from "./readAloudText";
import { createReadAloudThreadControls, readAloudEnabled } from "./readAloudThreadControls";

type Session = ReturnType<typeof createReadAloudSession>;
type Ports = {
  ref: ScopedThreadRef;
  threadTitle: string;
  projectTitle: string | undefined;
  open(changed: () => void): Session;
  canOperate(): boolean;
  forget(): void;
  player: {
    subscribe(listener: () => void): () => void;
    getSnapshot(): ReadAloudState;
    stop(): void;
  };
};

export function createGlobalReadAloud() {
  type Owner = ReturnType<typeof createOwner>;
  let active: Owner | null = null;
  let focused: Owner | null = null;
  let attachment: object | null = null;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };

  function createOwner({
    ref,
    threadTitle,
    projectTitle,
    open,
    canOperate,
    player,
    forget,
  }: Ports) {
    const controls = createReadAloudThreadControls();
    let disposed = false;
    const session = open(refresh);
    const binding = controls.bind(
      ref,
      session,
      () => focused === owner || active === owner,
      canOperate,
    );
    const readingMessage = () => messageInThread(ref, player.getSnapshot()) !== undefined;
    let manual = readingMessage();
    const unsubscribe = player.subscribe(() => {
      if (readingMessage()) {
        manual = true;
        refresh();
      } else if (manual) {
        // Seeking can publish idle and a new loading state in the same turn.
        queueMicrotask(() => {
          if (disposed || !manual || readingMessage()) return;
          manual = false;
          if (focused !== owner && owner.enabled && canOperate())
            void session.resumeAfterRecording();
          refresh();
        });
      }
    });
    const owner = {
      ref,
      threadTitle,
      projectTitle,
      session,
      controls,
      canOperate,
      readingMessage,
      get enabled() {
        return readAloudEnabled(session.getSnapshot());
      },
      dispose(clearMode: boolean) {
        if (disposed) return;
        disposed = true;
        if (active === owner) active = null;
        if (focused === owner) focused = null;
        unsubscribe();
        binding.detach();
        session.dispose();
        if (readingMessage()) player.stop();
        if (clearMode) forget();
      },
    };
    function refresh() {
      if (disposed) return;
      binding.refresh();
      const state = session.getSnapshot();
      const playing = state.controller.kind === "off" && state.playback !== null;
      if (owner.enabled || playing || readingMessage()) {
        if (active === owner) return;
        active?.dispose(true);
        active = owner;
      } else if (active === owner) {
        active = null;
        if (
          state.failure === "authorization" ||
          (state.controller.kind === "unavailable" && state.controller.reason === "scope")
        )
          forget();
        if (focused !== owner) owner.dispose(false);
      } else return;
      notify();
    }
    refresh();
    return owner;
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => active,
    getBackground: () => (active === focused ? null : active),
    controlsFor(ref: ScopedThreadRef) {
      if (focused && sameAssistantTarget(focused.ref, ref)) return focused.controls;
      return active && sameAssistantTarget(active.ref, ref) ? active.controls : null;
    },
    focus(ports: Ports) {
      const token = {};
      attachment = token;
      const previous = focused;
      const owner =
        active && sameAssistantTarget(active.ref, ports.ref) ? active : createOwner(ports);
      if (previous && previous !== active && previous !== owner) previous.dispose(false);
      owner.threadTitle = ports.threadTitle;
      owner.projectTitle = ports.projectTitle;
      focused = owner;
      notify();
      return () => {
        if (attachment !== token) return;
        attachment = null;
        focused = null;
        if (owner !== active) owner.dispose(false);
        notify();
      };
    },
    stop(owner: Owner) {
      if (active !== owner) return;
      owner.dispose(true);
      notify();
    },
    enqueueSelection(ref: ScopedThreadRef, input: ReadAloudSelection) {
      if (!active?.enabled || !sameAssistantTarget(active.ref, ref)) return false;
      if (active.canOperate()) active.session.enqueueSelection(input);
      return true;
    },
  };
}

export const activeGlobalReadAloud = createGlobalReadAloud();
