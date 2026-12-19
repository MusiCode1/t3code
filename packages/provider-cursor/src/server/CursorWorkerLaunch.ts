import {
  type AgentScopeShape,
  SandboxProviderLaunchError,
  wrapProviderAgent,
} from "@t3tools/shared/AgentScope";
import * as Effect from "effect/Effect";
import * as CursorAgentSdk from "./CursorAgentSdk.ts";
import type { CursorSdkWorkerLaunch } from "./CursorAgentSdkProcessRunner.ts";

export interface WorkerThread {
  readonly threadId: string;
  readonly cwd: string;
}

export function toRunnerError(
  method: string,
  cause: unknown,
): CursorAgentSdk.CursorAgentSdkRunnerError {
  return CursorAgentSdk.isCursorAgentSdkRunnerError(cause)
    ? cause
    : new CursorAgentSdk.CursorAgentSdkRunnerError({ method, cause });
}

export const prepareWorker = Effect.fn("CursorWorkerLaunch.prepareWorker")(function* (
  agentScope: AgentScopeShape,
  sandboxActive: boolean,
  hostEnvironment: NodeJS.ProcessEnv,
  resolveLaunch: Effect.Effect<CursorSdkWorkerLaunch>,
  thread: WorkerThread | undefined,
) {
  const launchFailure = (message: string) =>
    toRunnerError("worker.launch", new SandboxProviderLaunchError({ message }));
  const sandboxCommand = sandboxActive ? agentScope.sandboxCursorWorker : undefined;
  if (sandboxActive && (!sandboxCommand?.startsWith("/") || thread === undefined)) {
    return yield* launchFailure(
      "OpenShell requires a pinned Cursor SDK worker and a dedicated thread.",
    );
  }
  const launch: CursorSdkWorkerLaunch =
    sandboxCommand === undefined
      ? yield* resolveLaunch
      : { command: sandboxCommand, args: ["__cursor-sdk-worker"] };
  const env: NodeJS.ProcessEnv = sandboxActive
    ? {
        HOME: hostEnvironment.HOME,
        PATH: hostEnvironment.PATH,
        XDG_CONFIG_HOME: hostEnvironment.XDG_CONFIG_HOME,
        XDG_RUNTIME_DIR: hostEnvironment.XDG_RUNTIME_DIR,
      }
    : { ...hostEnvironment, ...launch.env, ELECTRON_RUN_AS_NODE: "1" };
  const wrapped = yield* (
    thread === undefined
      ? agentScope.wrap({
          command: launch.command,
          args: launch.args,
          name: "cursor-sdk",
          env,
          shared: true,
        })
      : wrapProviderAgent(agentScope, {
          command: launch.command,
          args: launch.args,
          name: "cursor-sdk",
          provider: "cursor",
          threadId: thread.threadId,
          cwd: thread.cwd,
          env: { T3CODE_THREAD_ID: thread.threadId },
        })
  ).pipe(Effect.mapError((cause) => toRunnerError("worker.launch", cause)));
  const unit = wrapped.unit;
  if (sandboxActive && unit === undefined) {
    return yield* launchFailure(
      "OpenShell did not bind the Cursor SDK worker to a managed launch.",
    );
  }

  return {
    launch,
    wrapped,
    unit,
    environment: { env, ...(sandboxActive ? { extendEnv: false } : {}) },
  };
});

export function makeWorkerAcquisition<
  W extends { readonly close: (graceful: boolean) => Effect.Effect<void> },
  Lease extends { readonly worker: W },
>(
  sandboxActive: boolean,
  spawnWorker: (thread: WorkerThread) => Effect.Effect<W, CursorAgentSdk.CursorAgentSdkRunnerError>,
  acquireWorker: Effect.Effect<Lease, CursorAgentSdk.CursorAgentSdkRunnerError>,
  releaseWorker: (lease: Lease) => Effect.Effect<void>,
) {
  const sandboxThreads = new Set<string>();
  return Effect.fn("CursorWorkerLaunch.acquire")(function* (
    input: CursorAgentSdk.CursorAgentSdkOpenInput,
  ) {
    if (!sandboxActive) {
      const lease = yield* acquireWorker;
      return { worker: lease.worker, release: releaseWorker(lease) };
    }
    const cwd = input.options.local?.cwd;
    if (typeof cwd !== "string" || !cwd.startsWith("/") || !input.threadId.trim()) {
      return yield* toRunnerError(
        "worker.launch",
        new SandboxProviderLaunchError({
          message: "OpenShell requires a dedicated Cursor thread and absolute workspace path.",
        }),
      );
    }
    if (sandboxThreads.has(input.threadId)) {
      return yield* toRunnerError(
        "worker.launch",
        new SandboxProviderLaunchError({
          message: "A Cursor SDK worker already owns this OpenShell thread.",
        }),
      );
    }
    sandboxThreads.add(input.threadId);
    const releaseThread = Effect.sync(() => {
      sandboxThreads.delete(input.threadId);
    });
    const worker = yield* spawnWorker({ threadId: input.threadId, cwd }).pipe(
      Effect.onError(() => releaseThread),
    );
    return { worker, release: worker.close(true).pipe(Effect.ensuring(releaseThread)) };
  });
}

export function openOptions(sandboxActive: boolean, input: CursorAgentSdk.CursorAgentSdkOpenInput) {
  const { apiKey: _apiKey, ...isolatedOptions } = input.options;
  const agentOptions = sandboxActive ? isolatedOptions : input.options;

  return { agentOptions, ...(sandboxActive ? { sandbox: true as const } : {}) };
}

export const checkTextGeneration = (sandboxActive: boolean) =>
  sandboxActive
    ? Effect.fail(
        toRunnerError(
          "textGenerate",
          new SandboxProviderLaunchError({
            message: "Cursor SDK cannot generate text outside an isolated thread.",
          }),
        ),
      )
    : Effect.void;
