// oxlint-disable effecttsgo/node-builtin-import -- The private Node HTTP agent owns the socket and revokes live streams.
import * as NodeHttp from "node:http";
import * as NodeStream from "node:stream";

import type { OrchestrationV2ProviderCapabilities } from "@t3tools/contracts/orchestrationV2";
import { AgentScope, SandboxProviderLaunchError } from "@t3tools/shared/AgentScope";
import { parseSemver } from "@t3tools/shared/semver";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";

import type { OpenCode2Connection } from "./v2/OpenCode2Server.ts";

export const OPEN_CODE_SANDBOX_UNAVAILABLE =
  "OpenShell requires a dedicated connection to an OpenCode server in this thread's sandbox.";

const failure = (message: string) => new SandboxProviderLaunchError({ message });

export const generationOf = (version: string) => {
  const major = parseSemver(version)?.major;
  return major === 1 ? "v1" : major === 2 ? "v2" : undefined;
};

export const restrictCapabilities = (capabilities: OrchestrationV2ProviderCapabilities) => ({
  ...capabilities,
  sessions: { ...capabilities.sessions, supportsMultipleProviderThreadsPerSession: false },
  threads: {
    ...capabilities.threads,
    canForkThread: false,
    canForkFromTurn: false,
    canForkFromSubagentThread: false,
  },
});

const makeTransport = (password: Redacted.Redacted) => {
  const agent = new NodeHttp.Agent({ keepAlive: true });
  const lifetime = new AbortController();
  return {
    revoke: () => {
      lifetime.abort();
      agent.destroy();
      Redacted.wipeUnsafe(password);
    },
    bind:
      (origin: string, authenticated: boolean): typeof globalThis.fetch =>
      async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        const signal = AbortSignal.any([request.signal, lifetime.signal]);
        signal.throwIfAborted();
        if (
          url.origin !== origin ||
          url.username ||
          url.password ||
          request.headers.has("upgrade")
        ) {
          throw new TypeError("Invalid OpenCode sandbox request.");
        }
        const headers = new Headers(request.headers);
        headers.delete("authorization");
        headers.delete("host");
        headers.set("accept-encoding", "identity");
        if (authenticated) {
          headers.set(
            "authorization",
            `Basic ${Buffer.from(`opencode:${Redacted.value(password)}`, "utf8").toString("base64")}`,
          );
        }
        const body = request.body === null ? undefined : Buffer.from(await request.arrayBuffer());
        signal.throwIfAborted();
        return new Promise<Response>((resolve, reject) => {
          // A dedicated agent avoids ambient proxies and makes open SSE sockets revocable.
          const outgoing = NodeHttp.request(
            url,
            { agent, signal, method: request.method, headers: Object.fromEntries(headers) },
            (incoming) => {
              const status = incoming.statusCode ?? 500;
              if (status < 200 || status > 599 || (status >= 300 && status < 400)) {
                incoming.destroy();
                reject(new Error("Unexpected OpenCode sandbox HTTP status."));
                return;
              }
              const responseHeaders = new Headers();
              for (const [name, value] of Object.entries(incoming.headers)) {
                if (typeof value === "string") responseHeaders.append(name, value);
                else for (const entry of value ?? []) responseHeaders.append(name, entry);
              }
              const responseBody =
                request.method === "HEAD" || status === 204 || status === 205
                  ? null
                  : (NodeStream.Readable.toWeb(incoming) as ReadableStream<Uint8Array>);
              if (responseBody === null) incoming.resume();
              resolve(new Response(responseBody, { status, headers: responseHeaders }));
            },
          );
          outgoing.once("error", () => reject(new Error("OpenCode sandbox transport failed.")));
          outgoing.end(body);
        });
      },
  };
};

export interface OpenCodeSandboxConnection {
  readonly threadId: string;
  readonly cwd: string;
  readonly generation: "v1" | "v2";
  readonly version: string;
  readonly url: string;
  readonly fetch: typeof globalThis.fetch;
  readonly lost: Effect.Effect<void>;
  readonly revoke: Effect.Effect<void>;
}

export const Session = Context.Reference<OpenCodeSandboxConnection | undefined>(
  "@t3tools/provider-opencode/server/OpenCodeSandbox/Session",
  { defaultValue: () => undefined },
);

export const OpenCode2Lease = Context.Reference<OpenCode2Connection | undefined>(
  "@t3tools/provider-opencode/server/OpenCodeSandbox/OpenCode2Lease",
  { defaultValue: () => undefined },
);

/** An adapter reports what its session can do, so it asks here when the session is isolated. */
export const sessionCapabilities = <C extends OrchestrationV2ProviderCapabilities>(
  capabilities: C,
) =>
  Effect.map(Session, (sandbox) =>
    sandbox === undefined ? capabilities : restrictCapabilities(capabilities),
  );

export const verifyVersion = <E>(
  sandbox: OpenCodeSandboxConnection,
  reported: Effect.Effect<string, E>,
) =>
  reported.pipe(
    Effect.mapError(() => failure("Could not authenticate to the OpenCode sandbox server.")),
    Effect.filterOrFail(
      (version) => version === sandbox.version,
      () => failure("The OpenCode sandbox server version did not match the pinned binary."),
    ),
  );

export const acquire = Effect.fn("OpenCodeSandbox.acquire")(function* (input: {
  readonly threadId: string;
  readonly cwd: string | null;
  readonly binaryPath: string;
}) {
  const scope = yield* AgentScope;
  const launcher = scope.sandboxOpenCode;
  if (scope.sandboxActive !== true || launcher === undefined) {
    return yield* failure("The OpenShell OpenCode HTTP launcher is unavailable.");
  }
  const path = yield* Path.Path;
  const { threadId, cwd, binaryPath } = input;
  if (
    threadId.trim().length === 0 ||
    !cwd ||
    !path.isAbsolute(cwd) ||
    !path.isAbsolute(binaryPath)
  ) {
    return yield* failure(
      "OpenShell OpenCode requires a thread, workspace and pinned absolute binary path.",
    );
  }
  const version = launcher.pinnedVersion(binaryPath);
  const generation = version === undefined ? undefined : generationOf(version);
  if (version === undefined || generation === undefined) {
    return yield* failure(
      "OpenShell has no compatible OpenCode binary pinned at the configured path.",
    );
  }

  const random = yield* SecureRandom.SecureRandom;
  const launchId = Base64Url.encode(yield* random.randomBytes(16));
  const password = Redacted.make(Base64Url.encode(yield* random.randomBytes(32)));
  const transport = makeTransport(password);
  const revoke = Effect.sync(transport.revoke);
  const lease = yield* Effect.acquireRelease(
    launcher.launch({ threadId, cwd, binaryPath, launchId, password }).pipe(
      Effect.onError(() => revoke),
      Effect.mapError(() => failure("Could not reserve an OpenCode sandbox launch.")),
    ),
    (lease) =>
      revoke.pipe(
        Effect.andThen(lease.close),
        Effect.catch(() => Effect.logError("Could not confirm OpenCode sandbox launch cleanup.")),
      ),
  );
  yield* lease.lost.pipe(Effect.andThen(revoke), Effect.forkScoped);
  const ready = yield* lease.ready.pipe(
    Effect.mapError(() => failure("The OpenCode sandbox server or forward failed to start.")),
    Effect.raceFirst(
      lease.lost.pipe(
        Effect.andThen(Effect.fail(failure("The OpenCode sandbox launch was lost."))),
      ),
    ),
    Effect.timeoutOrElse({
      duration: "30 seconds",
      orElse: () => Effect.fail(failure("Timed out waiting for the OpenCode sandbox forward.")),
    }),
  );
  if (
    ready.version !== version ||
    !Number.isInteger(ready.localPort) ||
    ready.localPort < 1 ||
    ready.localPort > 65535
  ) {
    return yield* failure(
      "OpenShell returned an unsupported OpenCode version or an invalid forward port.",
    );
  }
  const url = new URL(`http://127.0.0.1:${ready.localPort}`).origin;
  const unauthenticated = transport.bind(url, false);
  const sessionRoute = generation === "v1" ? "/session" : "/api/session";
  yield* Effect.tryPromise({
    try: async (signal) => {
      const response = await unauthenticated(`${url}${sessionRoute}`, { signal });
      await response.body?.cancel();
      if (response.status !== 401) throw new Error("OpenCode authentication was not required.");
    },
    catch: () => failure("The OpenCode sandbox forward did not require Basic authentication."),
  }).pipe(
    Effect.timeoutOrElse({
      duration: "5 seconds",
      orElse: () => Effect.fail(failure("Timed out checking OpenCode sandbox authentication.")),
    }),
  );
  return {
    threadId,
    cwd,
    generation,
    version,
    url,
    fetch: transport.bind(url, true),
    lost: lease.lost,
    revoke,
  } satisfies OpenCodeSandboxConnection;
});
