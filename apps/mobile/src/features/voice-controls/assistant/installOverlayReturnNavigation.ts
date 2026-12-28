import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { AppState } from "react-native";

import { environmentCatalog } from "../../../connection/catalog";
import { rootNavigationRef, whenRootNavigationReady } from "../../../lib/rootNavigation";
import { appAtomRegistry } from "../../../state/atom-registry";
import { environmentPresentations } from "../../../state/presentation";
import { environmentSession, sessionHasScope } from "../../../state/session";
import { environmentShell } from "../../../state/shell";
import { environmentThreadShells } from "../../../state/threads";
import { overlayReturnAccess } from "../core/overlayReturn";
import { androidVoiceOverlay } from "../io/androidVoiceOverlay";
import { createOverlayReturnConsumer } from "../io/overlayReturnConsumer";
import { openAssistantThread } from "./assistantNavigation";

function readReturnAccess(get: <A>(atom: Atom.Atom<A>) => A, ref: ScopedThreadRef) {
  const { environmentId } = ref;
  const catalog = get(environmentCatalog.catalogValueAtom);
  const presentation = get(environmentPresentations.presentationAtom(environmentId));
  const result = get(environmentSession.sessionStateAtom(environmentId));
  const thread = get(environmentThreadShells.threadShellAtom(ref));
  return overlayReturnAccess(ref, {
    catalogReady: catalog.isReady,
    registered: catalog.entries.has(environmentId),
    connected: presentation?.connection.phase === "connected",
    authorized: sessionHasScope(result, AuthOrchestrationOperateScope),
    denied: sessionDeniesScope(result, AuthOrchestrationOperateScope),
    synchronized: get(environmentShell.statusAtom(environmentId)) === "live",
    thread:
      thread && !thread.deletedAt && !thread.archivedAt
        ? { environmentId: thread.environmentId, threadId: thread.id }
        : null,
  });
}

export function installOverlayReturnNavigation(): () => void {
  const native = androidVoiceOverlay;
  if (!native?.peekOverlayReturnRequest || !native.acknowledgeOverlayReturnRequest) {
    return () => {};
  }

  const consumer = createOverlayReturnConsumer({
    active: () => AppState.currentState === "active",
    ready: () => rootNavigationRef.isReady(),
    whenReady: whenRootNavigationReady,
    async peek() {
      const request = await native.peekOverlayReturnRequest?.();
      if (!request) return null;
      return {
        id: request.id,
        remainingMs: request.remainingMs,
        ref: {
          environmentId: EnvironmentId.make(request.environmentId),
          threadId: ThreadId.make(request.threadId),
        },
      };
    },
    acknowledge: (id) => native.acknowledgeOverlayReturnRequest?.(id) ?? Promise.resolve(),
    access: (ref) => readReturnAccess((atom) => appAtomRegistry.get(atom), ref),
    watchAccess: (ref, wake) =>
      appAtomRegistry.subscribe(
        Atom.make((get) => readReturnAccess(get, ref)),
        wake,
      ),
    navigate: (ref) => openAssistantThread(ref),
  });
  const requested = native.addListener("onOverlayReturnRequested", consumer.changed);
  const appState = AppState.addEventListener("change", consumer.changed);
  const focus = AppState.addEventListener("focus", consumer.wake);
  consumer.wake();
  return () => {
    requested.remove();
    appState.remove();
    focus.remove();
    consumer.dispose();
  };
}
