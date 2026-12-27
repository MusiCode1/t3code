// oxlint-disable effecttsgo/node-builtin-import -- a real loopback server proves what the private transport sends
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Redacted from "effect/Redacted";

import { OpenCodeDriver } from "./driver.ts";
import * as OpenCodeRuntime from "./OpenCodeRuntime.ts";
import * as OpenCodeServerLedger from "./OpenCodeServerLedger.ts";
import { OPENCODE_2_RESPONSES } from "./probeResponses.fixture.ts";

const noHostProcess = Layer.succeed(
  ChildProcessSpawner.ChildProcessSpawner,
  ChildProcessSpawner.make(() => Effect.die("OpenShell must not start a host process")),
);

const layer = Layer.mergeAll(
  IdAllocator.layer,
  McpProviderSessions.layer,
  ProviderLatestVersions.layer,
  TestProviderHost.layer(),
  Layer.succeed(
    ProviderEventLoggers.ProviderEventLoggers,
    ProviderEventLoggers.NoOpProviderEventLoggers,
  ),
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(() => Effect.die("OpenShell must not use the host HTTP client")),
  ),
  OpenCodeRuntime.layer.pipe(Layer.provide(OpenCodeServerLedger.layerTest)),
).pipe(
  Layer.provideMerge(noHostProcess),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const sandboxServer = (respond: (pathname: string) => unknown) =>
  Effect.gen(function* () {
    const state = { password: "", requests: new Array<string>() };
    const server = yield* Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<NodeHttp.Server>((resolve) => {
            const http = NodeHttp.createServer((request, response) => {
              const expected = `Basic ${Buffer.from(`opencode:${state.password}`).toString("base64")}`;
              if (request.headers.authorization !== expected) {
                return void response.writeHead(401).end();
              }
              const { pathname } = new URL(request.url!, "http://sandbox");
              state.requests.push(pathname);
              if (pathname === "/event" || pathname === "/api/event") {
                response.writeHead(200, { "content-type": "text/event-stream" });
                return void response.write(
                  pathname === "/event"
                    ? ": connected\n\n"
                    : `data: ${JSON.stringify({ id: "evt_1", type: "server.connected", data: {} })}\n\n`,
                );
              }
              response.writeHead(200, { "content-type": "application/json" });
              response.end(JSON.stringify(respond(pathname)));
            });
            http.listen(0, "127.0.0.1", () => resolve(http));
          }),
      ),
      (http) =>
        Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              http.closeAllConnections();
              http.close(() => resolve());
            }),
        ),
    );
    return { state, port: (server.address() as NodeNet.AddressInfo).port };
  });

const generations = [
  { version: "1.14.19", respond: () => ({ healthy: true, version: "1.14.19" }) },
  {
    version: "2.2.7",
    respond: (pathname: string) =>
      pathname === "/api/info"
        ? { ...JSON.parse(OPENCODE_2_RESPONSES["/api/info"].body), version: "2.2.7" }
        : { location: { directory: "/workspace" }, data: [] },
  },
];

it.live.each(generations)(
  "keeps an OpenCode $version session inside its sandbox",
  ({ version, respond }) =>
    Effect.gen(function* () {
      const { state, port } = yield* sandboxServer(respond);
      const closed: Array<string> = [];
      const defaultScope = yield* AgentScope;
      const instance = yield* OpenCodeDriver.create({
        instanceId: ProviderInstanceId.make("opencode-sandbox"),
        displayName: undefined,
        environment: [],
        enabled: true,
        config: { ...OpenCodeDriver.defaultConfig(), binaryPath: "/pinned/opencode" },
      }).pipe(
        Effect.provideService(AgentScope, {
          ...defaultScope,
          sandboxActive: true,
          sandboxOpenCode: {
            pinnedVersion: (path) => (path === "/pinned/opencode" ? version : undefined),
            launch: ({ threadId, password }) =>
              Effect.sync(() => {
                state.password = Redacted.value(password);
                return {
                  ready: Effect.succeed({ localPort: port, version }),
                  lost: Effect.never,
                  close: Effect.sync(() => {
                    closed.push(threadId);
                  }),
                };
              }),
          },
        }),
      );
      const adapter = instance.orchestrationAdapter;
      assert.isTrue(adapter.sandboxLaunch);
      assert.isFalse((yield* adapter.getCapabilities()).threads.canForkThread);

      const threadId = ThreadId.make("thread-sandbox");
      const modelSelection = { instanceId: instance.instanceId, model: "opencode/big-pickle" };
      const runtimePolicy = {
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        cwd: "/workspace",
      };
      yield* Effect.scoped(
        Effect.gen(function* () {
          const session = yield* adapter.openSession({
            threadId,
            providerSessionId: ProviderSessionId.make("session-sandbox"),
            modelSelection,
            runtimePolicy,
          });
          assert.isFalse(session.providerSession.capabilities.threads.canForkThread);
          assert.isAbove(state.requests.length, 0);
          const foreign = yield* Effect.flip(
            session.ensureThread({
              threadId: ThreadId.make("another-thread"),
              modelSelection,
              runtimePolicy,
            }),
          );
          assert.include(foreign.message, "bound to its launch thread");
          assert.deepEqual(closed, []);
        }),
      );
      assert.deepEqual(closed, [threadId]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
);
