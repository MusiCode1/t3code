import { TextGenerationError } from "@t3tools/contracts/git";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { brokenVersionDetail } from "@t3tools/provider-core/server/compatibility";
import type {
  ProviderDriverCreateInput,
  ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import type { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import { makeLazyProviderAdapter } from "@t3tools/provider-core/server/lazyAdapter";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { turnScopedSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import type { OpenCodeSettings } from "../settings.ts";
import { OpenCode2ProviderCapabilities, OpenCodeProviderCapabilities } from "./capabilities.ts";
import * as OpenCodeRuntime from "./OpenCodeRuntime.ts";
import * as OpenCodeSandbox from "./OpenCodeSandbox.ts";
import { makePendingOpenCodeProvider } from "./status.ts";
import * as OpenCode2Client from "./v2/OpenCode2ClientService.ts";
import * as OpenCode2Server from "./v2/OpenCode2Server.ts";

const DRIVER_KIND = ProviderDriverKind.make("opencode");

const protocolError = (detail: string) =>
  new ProviderAdapter.ProviderAdapterProtocolError({ driver: DRIVER_KIND, detail });

const unavailable = (operation: string) =>
  new OpenCodeRuntime.OpenCodeRuntimeError({
    operation,
    detail: OpenCodeSandbox.OPEN_CODE_SANDBOX_UNAVAILABLE,
  });

/** The runtime an adapter gets in OpenShell: it reaches this session's sandbox and nothing else. */
const sandboxRuntime = (
  runtime: OpenCodeRuntime.OpenCodeRuntime["Service"],
): OpenCodeRuntime.OpenCodeRuntime["Service"] => ({
  ...runtime,
  runOpenCodeCommand: () => Effect.fail(unavailable("runOpenCodeCommand")),
  startOpenCodeServerProcess: () => Effect.fail(unavailable("startOpenCodeServerProcess")),
  connectToOpenCodeServer: Effect.fn("OpenCodeSandbox.connectToOpenCodeServer")(function* () {
    const sandbox = yield* OpenCodeSandbox.Session;
    if (sandbox === undefined) return yield* unavailable("connectToOpenCodeServer");
    const client = yield* runtime.createOpenCodeSdkClient({
      baseUrl: sandbox.url,
      directory: sandbox.cwd,
      fetch: sandbox.fetch,
    });
    const version = yield* OpenCodeSandbox.verifyVersion(
      sandbox,
      OpenCodeRuntime.verifyOpenCodeServerVersion(client),
    ).pipe(
      Effect.mapError(
        (cause) =>
          new OpenCodeRuntime.OpenCodeRuntimeError({
            operation: "connectToOpenCodeServer",
            detail: cause.message,
            cause,
          }),
      ),
    );
    return {
      url: sandbox.url,
      version,
      external: false,
      exitCode: sandbox.lost.pipe(Effect.as(1)),
    };
  }),
  createOpenCodeSdkClient: Effect.fn("OpenCodeSandbox.createOpenCodeSdkClient")(function* (input) {
    const sandbox = yield* OpenCodeSandbox.Session;
    if (sandbox === undefined || input.baseUrl !== sandbox.url) {
      return yield* unavailable("createOpenCodeSdkClient");
    }
    return yield* runtime.createOpenCodeSdkClient({
      baseUrl: sandbox.url,
      directory: sandbox.cwd,
      fetch: sandbox.fetch,
    });
  }),
});

const connectOpenCode2 = Effect.fn("OpenCodeSandbox.connectOpenCode2")(function* (
  sandbox: OpenCodeSandbox.OpenCodeSandboxConnection,
  loadClient: typeof OpenCode2Client.makeLazy,
) {
  const fetchClient = yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer));
  const opencode = yield* loadClient.pipe(
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.transform(fetchClient, (effect) =>
        effect.pipe(Effect.provideService(FetchHttpClient.Fetch, sandbox.fetch)),
      ),
    ),
  );
  // The sandbox transport replaces this header with the launch's own password.
  const api = yield* opencode.connect({ baseUrl: sandbox.url, password: "" });
  const version = yield* OpenCodeSandbox.verifyVersion(
    sandbox,
    OpenCode2Server.verifyServer(api.client),
  );
  const host = yield* ProviderHost.ProviderHost;
  const broken = brokenVersionDetail({
    name: "OpenCode",
    version,
    advisory: yield* host.compatibility(DRIVER_KIND, version),
  });
  if (broken !== undefined) return yield* protocolError(broken);
  return {
    ...api,
    url: sandbox.url,
    version,
    external: false,
    // The sandbox starts its own server, so nothing of T3's environment reaches it.
    environment: {},
    processExit: sandbox.lost,
  } satisfies OpenCode2Server.OpenCode2Connection;
});

/** Lends the session's own sandbox. A lost one is never replaced under the same session. */
const sandboxServer: OpenCode2Server.OpenCode2Server["Service"] = {
  withConnection: Effect.fn("OpenCodeSandbox.withConnection")(function* (use) {
    const connection = yield* OpenCodeSandbox.OpenCode2Lease;
    if (connection === undefined) return yield* unavailable("connectToOpenCodeServer");
    return yield* use(connection);
  }),
  forget: Effect.void,
  closeIdle: Effect.void,
  isRunning: Effect.succeed(false),
  connections: Stream.empty,
};

const bindToThread = (
  session: ProviderAdapter.ProviderAdapterSessionRuntime,
  threadId: string,
): ProviderAdapter.ProviderAdapterSessionRuntime => {
  const checkOwner = (candidate: string | null) =>
    candidate === threadId
      ? Effect.void
      : Effect.fail(protocolError("An OpenCode sandbox session is bound to its launch thread."));
  return {
    ...session,
    ensureThread: (input) =>
      checkOwner(input.threadId).pipe(Effect.andThen(session.ensureThread(input))),
    resumeThread: (input) =>
      checkOwner(input.providerThread.appThreadId).pipe(
        Effect.andThen(session.resumeThread(input)),
      ),
    forkThread: () =>
      Effect.fail(protocolError("Native OpenCode forks across isolated threads are unavailable.")),
  };
};

/** Host credentials, probes, and text generation stay off: every OpenShell thread owns a server. */
export const makeOpenCodeSandboxInstance = Effect.fn("makeOpenCodeSandboxInstance")(function* (
  input: ProviderDriverCreateInput<OpenCodeSettings>,
  identity: {
    readonly continuationIdentity: ProviderInstance["continuationIdentity"];
    readonly stampIdentity: ReturnType<typeof withInstanceIdentity>;
  },
  loadClient: typeof OpenCode2Client.makeLazy,
) {
  const { instanceId, displayName, accentColor, enabled, config } = input;
  const agentScope = yield* AgentScope;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const host = yield* ProviderHost.ProviderHost;
  const runtime = yield* OpenCodeRuntime.OpenCodeRuntime;
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;

  const pinnedVersion = path.isAbsolute(config.binaryPath)
    ? agentScope.sandboxOpenCode?.pinnedVersion(config.binaryPath)
    : undefined;
  const generation =
    pinnedVersion === undefined ? undefined : OpenCodeSandbox.generationOf(pinnedVersion);
  const sandboxLaunch =
    config.serverUrl.trim().length > 0
      ? "OpenShell OpenCode cannot connect to a configured server URL."
      : agentScope.sandboxOpenCode === undefined
        ? OpenCodeSandbox.OPEN_CODE_SANDBOX_UNAVAILABLE
        : generation === undefined
          ? "OpenShell has no compatible OpenCode binary pinned at the configured path."
          : true;

  // The user's MCP servers can carry host commands and secrets, so a sandbox gets only T3's own.
  const sandboxMcpSessions: McpProviderSessions.McpProviderSessions["Service"] = {
    ...mcpSessions,
    read: (threadId) =>
      mcpSessions
        .read(threadId)
        .pipe(
          Effect.map((session) =>
            session?.tools === undefined
              ? session
              : { ...session, tools: { ...session.tools, servers: [] } },
          ),
        ),
  };
  const planSelectionTransition = () => Effect.succeed(turnScopedSelectionTransition());
  const adapter = yield* generation === "v2"
    ? makeLazyProviderAdapter({
        instanceId,
        driver: DRIVER_KIND,
        getCapabilities: () => Effect.succeed(OpenCode2ProviderCapabilities),
        planSelectionTransition,
        loadModule: () => import("./v2/adapter.ts"),
        create: ({ make }) =>
          make(instanceId).pipe(
            Effect.provideService(OpenCode2Server.OpenCode2Server, sandboxServer),
            Effect.provideService(McpProviderSessions.McpProviderSessions, sandboxMcpSessions),
          ),
      })
    : makeLazyProviderAdapter({
        instanceId,
        driver: DRIVER_KIND,
        getCapabilities: () => Effect.succeed(OpenCodeProviderCapabilities),
        planSelectionTransition,
        loadModule: () => import("./adapter.ts"),
        create: ({ OpenCodeAdapterDriver }) =>
          OpenCodeAdapterDriver.create({
            instanceId,
            displayName,
            accentColor,
            environment: input.environment,
            enabled,
            config,
          }).pipe(
            Effect.provideService(OpenCodeRuntime.OpenCodeRuntime, sandboxRuntime(runtime)),
            Effect.provideService(McpProviderSessions.McpProviderSessions, sandboxMcpSessions),
          ),
      });
  const orchestrationAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
    ...adapter,
    sandboxLaunch,
    getCapabilities: () =>
      adapter.getCapabilities().pipe(Effect.map(OpenCodeSandbox.restrictCapabilities)),
    openSession: Effect.fn("OpenCodeSandbox.openSession")(function* (sessionInput) {
      const openError = (cause: unknown) =>
        new ProviderAdapter.ProviderAdapterOpenSessionError({
          driver: DRIVER_KIND,
          providerSessionId: sessionInput.providerSessionId,
          cause,
        });
      if (sandboxLaunch !== true) return yield* openError(sandboxLaunch);
      const scope = yield* Scope.fork(yield* Scope.Scope);
      return yield* Effect.gen(function* () {
        const sandbox = yield* OpenCodeSandbox.acquire({
          threadId: sessionInput.threadId,
          cwd: sessionInput.runtimePolicy.cwd,
          binaryPath: config.binaryPath,
        }).pipe(
          Effect.provideService(AgentScope, agentScope),
          Effect.provideService(Path.Path, path),
          Effect.provideService(SecureRandom.SecureRandom, random),
          Effect.mapError(openError),
        );
        const session = yield* Effect.gen(function* () {
          if (sandbox.generation !== generation) {
            return yield* protocolError("The OpenCode sandbox launch does not match this session.");
          }
          const lease =
            generation === "v2"
              ? yield* connectOpenCode2(sandbox, loadClient).pipe(
                  Effect.provideService(ProviderHost.ProviderHost, host),
                  Effect.mapError(openError),
                )
              : undefined;
          return yield* adapter
            .openSession(sessionInput)
            .pipe(Effect.provideService(OpenCodeSandbox.OpenCode2Lease, lease));
        }).pipe(
          Effect.provideService(OpenCodeSandbox.Session, sandbox),
          Effect.onError(() => sandbox.revoke),
        );
        yield* Effect.addFinalizer(() => sandbox.revoke);
        return bindToThread(session, sandbox.threadId);
      }).pipe(
        Effect.provideService(Scope.Scope, scope),
        Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
      );
    }),
  };

  const passiveSnapshot = makePendingOpenCodeProvider(config).pipe(
    Effect.map((draft) =>
      identity.stampIdentity(
        !enabled
          ? draft
          : sandboxLaunch === true
            ? {
                ...draft,
                installed: true,
                version: pinnedVersion ?? null,
                message:
                  "OpenCode checks its server and credentials when an isolated thread opens.",
              }
            : { ...draft, message: sandboxLaunch },
      ),
    ),
  );
  const snapshotSettings = yield* makeProviderSnapshotSettingsSource(config);
  const maintenance = makeManualOnlyProviderMaintenanceCapabilities({
    provider: DRIVER_KIND,
    packageName: null,
  });
  const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<OpenCodeSettings>>({
    resolveMaintenance: () => Effect.succeed(maintenance),
    getSettings: snapshotSettings.getSettings,
    streamSettings: snapshotSettings.streamSettings,
    haveSettingsChanged: haveProviderSnapshotSettingsChanged,
    checkProviderOnSettingsChange: () => false,
    initialSnapshot: () => passiveSnapshot,
    checkProvider: passiveSnapshot,
    checkUsageLimits: Effect.map(DateTime.now, (now) => ({
      checkedAt: DateTime.formatIso(now),
      windows: [],
      unavailable: {
        reason: "unsupported" as const,
        message: "OpenCode usage is unavailable without an isolated thread.",
      },
    })),
  }).pipe(
    Effect.mapError(
      (cause) =>
        new ProviderDriverError({
          driver: DRIVER_KIND,
          instanceId,
          detail: `Failed to build OpenCode snapshot: ${cause.message ?? String(cause)}`,
          cause,
        }),
    ),
  );

  return {
    instanceId,
    driverKind: DRIVER_KIND,
    continuationIdentity: identity.continuationIdentity,
    displayName,
    accentColor,
    enabled,
    snapshot,
    snapshotForCwd: () => snapshot.getSnapshot,
    orchestrationAdapter,
    textGeneration: TextGenerationOperations.fromRunner("OpenCodeSandbox", (operation) =>
      Effect.fail(
        new TextGenerationError({
          operation: operation.operation,
          detail: "OpenCode cannot generate text outside an isolated thread.",
        }),
      ),
    ),
  } satisfies ProviderInstance;
});
