import {
  AgentScope,
  type AgentScopeShape,
  SandboxProviderLaunchError,
  wrapProviderAgent,
} from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as CursorAgentSdk from "./CursorAgentSdk.ts";
import type { CursorAgentSdkProcessRunnerOptions } from "./CursorAgentSdkProcessRunner.ts";

type MakeProcessRunner = (
  options: CursorAgentSdkProcessRunnerOptions,
) => Effect.Effect<
  CursorAgentSdk.CursorAgentSdkRunner["Service"],
  never,
  ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
>;

const sandboxError = (method: string, message: string) =>
  new CursorAgentSdk.CursorAgentSdkRunnerError({
    method,
    cause: new SandboxProviderLaunchError({ message }),
  });

/** Gives every OpenShell thread its own process runner, so threads never share a worker. */
export const makeCursorSandboxRunner = Effect.fn("makeCursorSandboxRunner")(function* (
  makeProcessRunner: MakeProcessRunner,
  options: Omit<CursorAgentSdkProcessRunnerOptions, "resolveLaunch" | "sandbox">,
) {
  const agentScope = yield* AgentScope;
  const { HOME, PATH, XDG_CONFIG_HOME, XDG_RUNTIME_DIR } = yield* HostProcess.Environment;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const runnerScope = yield* Effect.scope;
  const openThreads = new Set<string>();

  const openIsolated = Effect.fnUntraced(function* (
    input: CursorAgentSdk.CursorAgentSdkOpenInput,
    launch: { readonly command: string; readonly cwd: string },
    threadScope: Scope.Scope,
  ) {
    const { unit, ...wrapped } = yield* wrapProviderAgent(agentScope, {
      command: launch.command,
      args: ["__cursor-sdk-worker"],
      name: "cursor-sdk",
      provider: "cursor",
      threadId: input.threadId,
      cwd: launch.cwd,
      env: { T3CODE_THREAD_ID: input.threadId },
    }).pipe(
      Effect.tap(({ unit }) =>
        unit === undefined ? Effect.void : Scope.addFinalizer(threadScope, agentScope.stop(unit)),
      ),
      Effect.uninterruptible,
      Effect.mapError(
        (cause) => new CursorAgentSdk.CursorAgentSdkRunnerError({ method: "worker.launch", cause }),
      ),
    );
    if (unit === undefined) {
      return yield* sandboxError(
        "worker.launch",
        "OpenShell did not bind the Cursor SDK worker to a managed launch.",
      );
    }
    // The thread scope stops the unit, so the process runner sees a launch without one.
    const threadAgentScope: AgentScopeShape = {
      ...agentScope,
      wrap: () => Effect.succeed(wrapped),
    };
    const runner = yield* makeProcessRunner({
      ...options,
      resolveLaunch: Effect.succeed({ command: wrapped.command, args: wrapped.args }),
      sandbox: true,
    }).pipe(
      Effect.provideService(AgentScope, threadAgentScope),
      Effect.provideService(HostProcess.Environment, {
        HOME,
        PATH,
        XDG_CONFIG_HOME,
        XDG_RUNTIME_DIR,
      }),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Scope.provide(threadScope),
    );
    const { apiKey: _apiKey, ...isolatedOptions } = input.options;
    return yield* runner.open({ ...input, options: isolatedOptions });
  });

  return CursorAgentSdk.CursorAgentSdkRunner.of({
    open: Effect.fn("CursorSandboxRunner.open")(function* (input) {
      const command = agentScope.sandboxCursorWorker;
      if (!command?.startsWith("/")) {
        return yield* sandboxError(
          "worker.launch",
          "OpenShell requires a pinned Cursor SDK worker and a dedicated thread.",
        );
      }
      const cwd = input.options.local?.cwd;
      if (typeof cwd !== "string" || !cwd.startsWith("/") || !input.threadId.trim()) {
        return yield* sandboxError(
          "worker.launch",
          "OpenShell requires a dedicated Cursor thread and absolute workspace path.",
        );
      }
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          if (openThreads.has(input.threadId)) {
            return yield* sandboxError(
              "worker.launch",
              "A Cursor SDK worker already owns this OpenShell thread.",
            );
          }
          openThreads.add(input.threadId);
          const threadScope = yield* Scope.fork(runnerScope);
          const release = Scope.close(threadScope, Exit.void).pipe(
            Effect.ensuring(Effect.sync(() => openThreads.delete(input.threadId))),
          );
          const session = yield* restore(openIsolated(input, { command, cwd }, threadScope)).pipe(
            Effect.onError(() => release),
          );
          const close = yield* Effect.cached(session.close.pipe(Effect.ensuring(release)));
          return { ...session, close };
        }),
      );
    }),
    textGenerate: Effect.fn("CursorSandboxRunner.textGenerate")(function* () {
      return yield* sandboxError(
        "textGenerate",
        "Cursor SDK cannot generate text outside an isolated thread.",
      );
    }),
    assertComplete: Effect.void,
  });
});
