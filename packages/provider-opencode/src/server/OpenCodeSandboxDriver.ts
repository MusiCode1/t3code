import { ProviderDriverKind, TextGenerationError } from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import type { OpenCodeSettings } from "../settings.ts";
import * as OpenCodeRuntime from "./OpenCodeRuntime.ts";
import * as OpenCodeSandbox from "./OpenCodeSandbox.ts";
import { makePendingOpenCodeProvider } from "./status.ts";
import type { ProbedOpenCode } from "./versionProbe.ts";

const DRIVER_KIND = ProviderDriverKind.make("opencode");
type Adapter = ProviderAdapter.ProviderAdapter["Service"];

function launchPolicy(
  serverUrl: string,
  launcherAvailable: boolean,
  pinnedVersion: string | undefined,
) {
  const pinnedGeneration =
    pinnedVersion === undefined ? undefined : OpenCodeSandbox.generationOf(pinnedVersion);
  const sandboxLaunch =
    serverUrl.trim().length > 0
      ? "OpenShell OpenCode cannot connect to a configured server URL."
      : !launcherAvailable
        ? OpenCodeRuntime.OPEN_CODE_SANDBOX_UNAVAILABLE
        : pinnedGeneration === undefined
          ? "OpenShell has no compatible OpenCode binary pinned at the configured path."
          : true;

  return {
    sandboxLaunch,
    pinned:
      sandboxLaunch === true && pinnedGeneration !== undefined && pinnedVersion !== undefined
        ? ({ generation: pinnedGeneration, version: pinnedVersion } as const)
        : undefined,
  } as const;
}

export const make = Effect.fn("OpenCodeSandboxDriver.make")(function* (
  effectiveConfig: OpenCodeSettings,
) {
  const pathService = yield* Path.Path;
  const agentScope = yield* AgentScope;
  const sandboxActive = agentScope.sandboxActive === true;
  const random = yield* SecureRandom.SecureRandom;
  const pinnedVersion =
    sandboxActive && pathService.isAbsolute(effectiveConfig.binaryPath)
      ? agentScope.sandboxOpenCode?.pinnedVersion(effectiveConfig.binaryPath)
      : undefined;

  const { sandboxLaunch, pinned } = launchPolicy(
    effectiveConfig.serverUrl,
    agentScope.sandboxOpenCode !== undefined,
    pinnedVersion,
  );
  const noSandboxProbe = Effect.fail(
    new OpenCodeRuntime.OpenCodeRuntimeError({
      operation: "probeOpenCodeRuntime",
      detail: OpenCodeRuntime.OPEN_CODE_SANDBOX_UNAVAILABLE,
    }),
  );

  const wrapAdapter = (
    hostAdapter: Adapter,
    openCodeV1Adapter: Adapter,
    openCodeV2Adapter: Adapter,
    record: (value: ProbedOpenCode) => Effect.Effect<unknown>,
  ): Adapter =>
    sandboxActive
      ? {
          ...hostAdapter,
          sandboxLaunch,
          getCapabilities: () =>
            hostAdapter.getCapabilities().pipe(Effect.map(OpenCodeSandbox.restrictCapabilities)),
          openSession: Effect.fn("OpenCodeDriver.openSandboxSession")(function* (input) {
            if (sandboxLaunch !== true) {
              return yield* new ProviderAdapter.ProviderAdapterOpenSessionError({
                driver: DRIVER_KIND,
                providerSessionId: input.providerSessionId,
                cause: sandboxLaunch,
              });
            }
            const scope = yield* Scope.fork(yield* Scope.Scope);
            return yield* Effect.gen(function* () {
              const sandbox = yield* OpenCodeSandbox.acquire({
                threadId: input.threadId,
                cwd: input.runtimePolicy.cwd,
                binaryPath: effectiveConfig.binaryPath,
              }).pipe(
                Effect.provideService(AgentScope, agentScope),
                Effect.provideService(Path.Path, pathService),
                Effect.provideService(SecureRandom.SecureRandom, random),
                Effect.mapError(
                  (cause) =>
                    new ProviderAdapter.ProviderAdapterOpenSessionError({
                      driver: DRIVER_KIND,
                      providerSessionId: input.providerSessionId,
                      cause,
                    }),
                ),
              );
              const adapter = sandbox.generation === "v1" ? openCodeV1Adapter : openCodeV2Adapter;
              const session = yield* adapter.openSession(input).pipe(
                Effect.provideService(OpenCodeSandbox.Session, sandbox),
                Effect.onError(() => sandbox.revoke),
              );
              yield* Effect.addFinalizer(() => sandbox.revoke);
              yield* record({
                generation: sandbox.generation,
                version: sandbox.version,
              });
              return session;
            }).pipe(
              Effect.provideService(Scope.Scope, scope),
              Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
            );
          }),
        }
      : hostAdapter;

  const snapshot = makePendingOpenCodeProvider(effectiveConfig).pipe(
    Effect.map((draft) =>
      !effectiveConfig.enabled
        ? draft
        : sandboxLaunch === true
          ? {
              ...draft,
              installed: true,
              version: pinnedVersion ?? null,
              message: "OpenCode checks its server and credentials when an isolated thread opens.",
            }
          : { ...draft, message: sandboxLaunch },
    ),
  );
  return { active: sandboxActive, pinned, noSandboxProbe, wrapAdapter, snapshot };
});

export const textGeneration = TextGenerationOperations.fromRunner("OpenCodeSandbox", (input) =>
  Effect.fail(
    new TextGenerationError({
      operation: input.operation,
      detail: "OpenCode cannot generate text outside an isolated thread.",
    }),
  ),
);
export const usage = Effect.gen(function* () {
  return {
    checkedAt: DateTime.formatIso(yield* DateTime.now),
    windows: [],
    unavailable: {
      reason: "unsupported" as const,
      message: "OpenCode usage is unavailable without an isolated thread.",
    },
  };
});
