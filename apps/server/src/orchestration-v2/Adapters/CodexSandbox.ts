import type { ProviderThreadId, ProviderSessionId, ProviderSetupError } from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { AgentScope, type AgentScopeShape, wrapProviderAgent } from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type { CodexEffectiveRuntime } from "../../provider/CodexManagedRuntime.ts";
import { codexAppServerArgs, resolveCodexLaunchArgs } from "../../provider/codexLaunchArgs.ts";
import {
  codexAppServerEnvironment,
  resolveCodexAppServerArgs,
} from "../../provider/CodexProvider.ts";
import {
  CODEX_DRIVER_KIND,
  CodexProviderCapabilities,
  type CodexAppServerClientOpenInput,
} from "./CodexAdapterSupport.ts";

export const capabilitiesFor = (agentScope: AgentScopeShape) =>
  agentScope.sandboxActive === true
    ? {
        ...CodexProviderCapabilities,
        sessions: {
          ...CodexProviderCapabilities.sessions,
          supportsMultipleProviderThreadsPerSession: false,
        },
        threads: {
          ...CodexProviderCapabilities.threads,
          canForkThread: false,
          canForkFromTurn: false,
          canForkWhileSourceRunning: false,
          canForkFromSubagentThread: false,
        },
      }
    : CodexProviderCapabilities;

export const checkFork = (scope: AgentScopeShape, providerThreadId: ProviderThreadId) =>
  scope.sandboxActive === true
    ? Effect.fail(
        new ProviderAdapter.ProviderAdapterForkThreadError({
          driver: CODEX_DRIVER_KIND,
          providerThreadId,
          cause: "A native Codex fork cannot run in another thread's OpenShell sandbox.",
        }),
      )
    : Effect.void;

export const resolveRuntime = Effect.fn("CodexSandbox.resolveRuntime")(function* (
  scope: AgentScopeShape,
  providerSessionId: ProviderSessionId,
  hostRuntime: Effect.Effect<CodexEffectiveRuntime, ProviderSetupError, Scope.Scope> | undefined,
) {
  if (scope.sandboxActive === true || hostRuntime === undefined) return undefined;
  return yield* hostRuntime.pipe(
    Effect.mapError(
      (cause) =>
        new ProviderAdapter.ProviderAdapterOpenSessionError({
          driver: CODEX_DRIVER_KIND,
          providerSessionId,
          cause,
        }),
    ),
  );
});

export interface SpawnInput {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly extendEnv?: boolean | undefined;
  readonly threadId?: string | undefined;
}

export const wrapLaunch = Effect.fn("CodexSandbox.wrapLaunch")(function* (input: SpawnInput) {
  const agentScope = yield* AgentScope;
  const sandboxed = agentScope.sandboxActive === true;
  const launch = yield* wrapProviderAgent(agentScope, {
    command: input.command,
    args: input.args,
    name: "codex",
    provider: "codex",
    threadId: input.threadId,
    cwd: input.cwd,
    env: input.env,
    shared: !sandboxed,
  });
  const env = sandboxed ? undefined : input.env;
  const extendEnv = sandboxed ? undefined : input.extendEnv;

  return { launch, env, extendEnv };
});

export const prepareLaunch = Effect.fn("CodexSandbox.prepareLaunch")(function* (
  input: CodexAppServerClientOpenInput,
) {
  const agentScope = yield* AgentScope;
  const sandboxed = agentScope.sandboxActive === true;
  const environment = {
    ...codexAppServerEnvironment(input.environment),
    ...(input.settings.homePath ? { CODEX_HOME: input.settings.homePath } : {}),
  };
  const binaryPath = input.settings.binaryPath || "codex";
  const args = sandboxed
    ? codexAppServerArgs()
    : yield* resolveCodexAppServerArgs({
        binaryPath,
        launchArgs: resolveCodexLaunchArgs(input.settings.launchArgs, input.environment),
        cwd: yield* HostProcess.WorkingDirectory,
        environment,
      });

  return {
    command: binaryPath,
    args,
    ...(sandboxed ? { cwd: input.runtimePolicy.cwd ?? undefined } : { env: environment }),
    threadId: input.threadId,
  };
});
