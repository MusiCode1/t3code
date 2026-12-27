import { AuthOrchestrationReadScope, sessionGrantsScope } from "@t3tools/contracts/auth";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type {
  SandboxPermissionGrant,
  SandboxPermissionRequest,
  SandboxPermissionState,
} from "@t3tools/contracts/sandboxPermissions";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { subscribeDynamicWithSession } from "../rpc/client.ts";
import type { RpcSession } from "../rpc/session.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentSubscriptionAtomFamily,
  environmentConnectionAtom,
  runAtomCommand,
  squashAtomCommandFailure,
} from "./runtime.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";

type Operation = "answer" | "revoke";
type ItemId = SandboxPermissionGrant["item"]["itemId"];

interface Interaction {
  readonly selected: ReadonlySet<ItemId>;
  readonly selectionRequestId: SandboxPermissionRequest["requestId"] | null;
  readonly busy: Operation | null;
  readonly revoked: boolean;
  readonly error: { readonly operation: Operation; readonly cause: unknown } | null;
}

interface ObservedPermissions {
  readonly transport: RpcSession;
  readonly state: SandboxPermissionState;
  readonly latestRequest: SandboxPermissionRequest | null;
  readonly resultRequest: SandboxPermissionRequest | null;
}

const idle: Interaction = {
  selected: new Set<ItemId>(),
  selectionRequestId: null,
  busy: null,
  revoked: false,
  error: null,
};

export function createSandboxPermissionAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const sessions = createEnvironmentSessionAtoms(runtime);
  const answer = createEnvironmentRpcCommand(runtime, {
    tag: WS_METHODS.sandboxPermissionsAnswer,
    label: "sandbox-permissions:answer",
  });
  const revoke = createEnvironmentRpcCommand(runtime, {
    tag: WS_METHODS.sandboxPermissionsRevoke,
    label: "sandbox-permissions:revoke",
  });
  const watch = createEnvironmentSubscriptionAtomFamily(runtime, {
    label: "sandbox-permissions:watch",
    idleTtlMs: 0,
    subscribe: (input: { readonly threadId: ScopedThreadRef["threadId"] }) =>
      subscribeDynamicWithSession(WS_METHODS.sandboxPermissionsWatch, () =>
        Effect.succeed(input),
      ).pipe(
        Stream.scan(
          (): ObservedPermissions | null => null,
          (previous, [transport, state]) => {
            const latestRequest = state.pending ?? previous?.latestRequest ?? null;
            const resultId = state.lastResult?.requestId;
            const resultRequest =
              [latestRequest, previous?.latestRequest, previous?.resultRequest].find(
                (request) => request != null && request.requestId === resultId,
              ) ?? null;
            return { transport, state, latestRequest, resultRequest };
          },
        ),
      ),
  });
  const interactionAtom = Atom.family((_key: string) => Atom.make(idle));
  const panel = Atom.family((key: string) => {
    const { environmentId, threadId } = parseThreadKey(key);
    const subscription = watch({ environmentId, input: { threadId } });
    return Atom.make((get) => {
      const sessionState = get(sessions.sessionStateAtom(environmentId));
      const session = AsyncResult.isSuccess(sessionState) ? sessionState.value : null;
      const interaction = get(interactionAtom(key));

      if (session === null || !sessionGrantsScope(session, AuthOrchestrationReadScope)) return null;

      const result = get(subscription);
      const snapshot = Option.getOrNull(AsyncResult.value(result));
      if (snapshot === null || snapshot.state.threadId !== threadId) return null;
      const { state, resultRequest } = snapshot;
      const connection = AsyncResult.getOrElse(
        get(environmentConnectionAtom(runtime, environmentId)),
        () => null,
      );
      const connected = connection?.[0].phase === "connected";
      const currentTransport = connection === null ? null : Option.getOrNull(connection[1]);
      const sync: "reconnecting" | "unavailable" | "syncing" | "ready" = !connected
        ? "reconnecting"
        : result._tag === "Failure"
          ? "unavailable"
          : currentTransport !== snapshot.transport || sessionState.waiting
            ? "syncing"
            : "ready";
      const isUser = session.sessionId !== undefined;
      const canAnswer = isUser && get(answer.permissionAtom(environmentId));
      const canRevoke = isUser && get(revoke.permissionAtom(environmentId));
      const selected =
        state.pending?.requestId === interaction.selectionRequestId
          ? interaction.selected
          : idle.selected;
      return { state, resultRequest, sync, canAnswer, canRevoke, ...interaction, selected };
    });
  });

  function select(registry: AtomRegistry.AtomRegistry, ref: ScopedThreadRef, itemId: ItemId) {
    const key = threadKey(ref);
    const view = registry.get(panel(key));
    const pending = view?.state.pending;
    if (
      view === null ||
      !view.canAnswer ||
      view.sync !== "ready" ||
      view.busy !== null ||
      !pending?.items.some((item) => item.itemId === itemId)
    )
      return;

    const selected = new Set(view.selected);
    if (selected.has(itemId)) selected.delete(itemId);
    else selected.add(itemId);
    registry.set(interactionAtom(key), {
      ...registry.get(interactionAtom(key)),
      selected,
      selectionRequestId: pending.requestId,
    });
  }

  async function mutate(
    registry: AtomRegistry.AtomRegistry,
    ref: ScopedThreadRef,
    action:
      | {
          readonly type: "answer";
          readonly requestId: SandboxPermissionRequest["requestId"];
          readonly denyAll: boolean;
        }
      | { readonly type: "revoke"; readonly grant: SandboxPermissionGrant },
  ) {
    const key = threadKey(ref);
    const view = registry.get(panel(key));
    if (view === null || view.sync !== "ready" || view.busy !== null) return;
    const target = { environmentId: ref.environmentId };
    const pending = view.state.pending;
    const interaction = interactionAtom(key);

    const begin = () => {
      const unmount = registry.mount(interaction);
      registry.set(interaction, {
        ...registry.get(interaction),
        busy: action.type,
        revoked: false,
        error: null,
      });
      return unmount;
    };
    let unmount: () => void;
    let result: AsyncResult.AsyncResult<unknown, unknown>;
    if (action.type === "answer") {
      if (
        !view.canAnswer ||
        !pending ||
        pending.requestId !== action.requestId ||
        (!action.denyAll && view.selected.size === 0)
      )
        return;
      unmount = begin();
      result = await runAtomCommand(
        registry,
        answer,
        {
          ...target,
          input: {
            threadId: ref.threadId,
            requestId: pending.requestId,
            decisions: pending.items.map(({ itemId }) => ({
              itemId,
              approved: !action.denyAll && view.selected.has(itemId),
            })),
          },
        },
        { reportFailure: false, reportDefect: false },
      );
    } else {
      const { requestId, item } = action.grant;
      if (
        !view.canRevoke ||
        !view.state.grants.some(
          (grant) => grant.requestId === requestId && grant.item.itemId === item.itemId,
        )
      )
        return;
      unmount = begin();
      result = await runAtomCommand(
        registry,
        revoke,
        { ...target, input: { threadId: ref.threadId, requestId, itemId: item.itemId } },
        { reportFailure: false, reportDefect: false },
      );
    }
    registry.set(interaction, {
      ...registry.get(interaction),
      busy: null,
      revoked: action.type === "revoke" && result._tag === "Success",
      error:
        result._tag === "Failure"
          ? { operation: action.type, cause: squashAtomCommandFailure(result) }
          : null,
    });
    unmount();
  }

  return {
    panelAtom: (ref: ScopedThreadRef) => panel(threadKey(ref)),
    watchAtom: (ref: ScopedThreadRef) =>
      watch({ environmentId: ref.environmentId, input: { threadId: ref.threadId } }),
    select,
    mutate,
  };
}

export function hasSandboxPermissionActivity(state: SandboxPermissionState): boolean {
  return state.pending !== null || state.grants.length > 0 || state.lastResult !== null;
}
