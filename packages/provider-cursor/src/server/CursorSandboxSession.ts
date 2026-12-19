import type { ThreadId } from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { type AgentScopeShape, SandboxProviderLaunchError } from "@t3tools/shared/AgentScope";
import * as Effect from "effect/Effect";
import type * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import type * as CursorAgentSdk from "./CursorAgentSdk.ts";

export function launchSupport(agentScope: AgentScopeShape) {
  return agentScope.sandboxCursorWorker?.startsWith("/") &&
    agentScope.sandboxProviderLaunch !== undefined
    ? true
    : "OpenShell requires a pinned Cursor SDK worker with in-box authentication.";
}

export const bind = Effect.fn("CursorSandboxSession.bind")(function* (
  sandboxActive: boolean,
  input: ProviderAdapter.ProviderAdapterOpenSessionInput,
  path: Path.Path,
) {
  if (
    sandboxActive &&
    (!input.threadId.trim() || !path.isAbsolute(input.runtimePolicy.cwd ?? ""))
  ) {
    return yield* new SandboxProviderLaunchError({
      message: "OpenShell requires a dedicated Cursor thread and absolute workspace path.",
    });
  }
  const requireThreadOwner = (threadId: ThreadId | null) =>
    sandboxActive && threadId !== input.threadId
      ? Effect.fail(
          new SandboxProviderLaunchError({
            message: "An OpenShell Cursor session cannot attach to a different thread.",
          }),
        )
      : Effect.void;

  return requireThreadOwner;
});

export const scoped = (
  sandboxActive: boolean,
  sessionScope: Scope.Scope,
  sdkOpen: ReturnType<CursorAgentSdk.CursorAgentSdkRunner["Service"]["open"]>,
) =>
  sandboxActive
    ? Scope.provide(
        Effect.acquireRelease(sdkOpen, (opened) => opened.close.pipe(Effect.ignore), {
          interruptible: true,
        }),
        sessionScope,
      )
    : Scope.provide(sdkOpen, sessionScope);
