import { ProviderDriverKind } from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  brokenVersionDetail,
  type ProviderCompatibilityLookup,
} from "@t3tools/provider-core/server/compatibility";
import * as Effect from "effect/Effect";
import * as OpenCodeRuntime from "./OpenCodeRuntime.ts";
import * as OpenCodeSandbox from "./OpenCodeSandbox.ts";
import type * as OpenCode2Client from "./v2/OpenCode2ClientService.ts";
import * as OpenCode2Server from "./v2/OpenCode2Server.ts";

const driver = ProviderDriverKind.make("opencode");
type Sandbox = OpenCodeSandbox.OpenCodeSandboxConnection;

export const checkOwner = (sandbox: Sandbox | undefined, threadId: string | null) =>
  sandbox !== undefined && sandbox.threadId !== threadId
    ? Effect.fail(
        new ProviderAdapter.ProviderAdapterProtocolError({
          driver,
          detail: "An OpenCode sandbox session is bound to its launch thread.",
        }),
      )
    : Effect.void;

export const checkFork = (sandbox: Sandbox | undefined) =>
  sandbox === undefined
    ? Effect.void
    : Effect.fail(
        new ProviderAdapter.ProviderAdapterProtocolError({
          driver,
          detail: "Native OpenCode forks across isolated threads are unavailable.",
        }),
      );

export const connectV1 = Effect.fn("OpenCodeSandboxSession.connectV1")(function* (
  sandbox: Sandbox,
  threadId: string,
  runtime: OpenCodeRuntime.OpenCodeRuntime["Service"],
) {
  if (sandbox.generation !== "v1" || sandbox.threadId !== threadId) {
    return yield* new ProviderAdapter.ProviderAdapterProtocolError({
      driver,
      detail: "The OpenCode 1 sandbox launch does not match this session.",
    });
  }
  const sandboxClient = yield* runtime.createOpenCodeSdkClient({
    baseUrl: sandbox.url,
    directory: sandbox.cwd,
    fetch: sandbox.fetch,
  });
  const connection: OpenCodeRuntime.OpenCodeServerConnection = {
    url: sandbox.url,
    version: yield* OpenCodeSandbox.verifyVersion(
      sandbox,
      OpenCodeRuntime.verifyOpenCodeServerVersion(sandboxClient),
    ),
    external: false,
    exitCode: sandbox.lost.pipe(Effect.as(1)),
  };

  return { client: sandboxClient, connection };
});

const connectSandbox = Effect.fn("OpenCode2Server.connectSandbox")(function* (
  sandbox: OpenCodeSandbox.OpenCodeSandboxConnection,
  opencode: OpenCode2Client.OpenCode2Client["Service"],
) {
  const api = yield* opencode.connect({ baseUrl: sandbox.url, fetch: sandbox.fetch });
  const version = yield* OpenCodeSandbox.verifyVersion(
    sandbox,
    OpenCode2Server.verifyServer(api.client),
  );
  return {
    ...api,
    url: sandbox.url,
    version,
    external: false,
    processExit: sandbox.lost,
  } satisfies OpenCode2Server.OpenCode2Connection;
});

export const connectV2 = Effect.fn("OpenCodeSandboxSession.connectV2")(function* (
  sandbox: Sandbox,
  threadId: string,
  opencode: OpenCode2Client.OpenCode2Client["Service"] | undefined,
  compatibility: ProviderCompatibilityLookup,
) {
  if (opencode === undefined || sandbox.generation !== "v2" || sandbox.threadId !== threadId) {
    return yield* new ProviderAdapter.ProviderAdapterProtocolError({
      driver,
      detail: "The OpenCode 2 sandbox launch does not match this session.",
    });
  }
  const connection = yield* connectSandbox(sandbox, opencode);
  const broken = brokenVersionDetail({
    name: "OpenCode",
    version: connection.version,
    advisory: yield* compatibility(driver, connection.version),
  });
  if (broken !== undefined) {
    return yield* new ProviderAdapter.ProviderAdapterProtocolError({
      driver,
      detail: broken,
    });
  }

  return connection;
});
