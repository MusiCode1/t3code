// @effect-diagnostics nodeBuiltinImport:off -- The lease keeps a private stdin pipe open for the wrapper's lifetime.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";

import {
  type SandboxOpenCodeLaunchInput,
  type SandboxOpenCodeLease,
  SandboxProviderLaunchError,
} from "@t3tools/shared/AgentScope";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

const versionPattern =
  /^[12]\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const launchIdPattern = /^[A-Za-z0-9_-]{22}$/;
const passwordPattern = /^[A-Za-z0-9_-]{43}$/;
const readinessLimit = 1024;
const Readiness = Schema.Struct({
  localPort: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
  version: Schema.String,
});
const decodeReadiness = Schema.decodeUnknownOption(Schema.fromJsonString(Readiness));

export const pinnedVersion = (version: string | undefined) =>
  version !== undefined &&
  version.length <= 128 &&
  version === version.trim() &&
  versionPattern.test(version)
    ? version
    : undefined;

export const start = (
  helper: string,
  box: string,
  input: SandboxOpenCodeLaunchInput,
  version: string,
  confirmStop: Effect.Effect<void, SandboxProviderLaunchError>,
): SandboxOpenCodeLease => {
  const { launchId, cwd, binaryPath } = input;
  const password = Redacted.value(input.password);
  if (
    launchId.length !== 22 ||
    !launchIdPattern.test(launchId) ||
    !NodePath.isAbsolute(cwd) ||
    cwd.includes("\0") ||
    !passwordPattern.test(password)
  ) {
    throw new Error("Invalid launch input");
  }
  const passwordBytes = Buffer.from(password, "base64url");
  if (passwordBytes.toString("base64url") !== password) throw new Error("Invalid password");
  const child = NodeChildProcess.spawn(helper, ["opencode", box, launchId, cwd, binaryPath], {
    stdio: ["pipe", "pipe", "ignore"],
  });
  const ready = Deferred.makeUnsafe<typeof Readiness.Type, SandboxProviderLaunchError>();
  const lost = Deferred.makeUnsafe<void>();
  const exited = Deferred.makeUnsafe<void>();
  const closeGate = Semaphore.makeUnsafe(1);
  let available = true;
  let confirmed = false;
  let receivedReadiness = false;
  let buffered = Buffer.alloc(0);
  const unavailable = new SandboxProviderLaunchError({
    message: "The OpenShell OpenCode server or forward is unavailable.",
  });
  const markLost = () => {
    available = false;
    buffered = Buffer.alloc(0);
    Deferred.doneUnsafe(lost, Effect.void);
    Deferred.doneUnsafe(ready, Effect.fail(unavailable));
  };
  const endInput = () => {
    if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end();
  };
  const protocolFailure = () => {
    markLost();
    if (!receivedReadiness) endInput();
  };
  child.once("exit", () => {
    markLost();
    Deferred.doneUnsafe(exited, Effect.void);
  });
  child.on("error", () => {
    protocolFailure();
    // A failed spawn has no process and does not emit exit.
    if (child.pid === undefined) Deferred.doneUnsafe(exited, Effect.void);
  });
  child.stdin.on("error", markLost);
  child.stdin.once("close", markLost);
  child.stdout.on("error", protocolFailure);
  child.stdout.once("end", markLost);
  child.stdout.on("data", (chunk: Buffer) => {
    if (!available) return;
    if (receivedReadiness || buffered.length + chunk.length > readinessLimit) {
      protocolFailure();
      return;
    }
    buffered = Buffer.concat([buffered, chunk]);
    const newline = buffered.indexOf(0x0a);
    if (newline === -1) return;
    const reply = Option.getOrUndefined(
      decodeReadiness(buffered.subarray(0, newline).toString("utf8")),
    );
    if (newline !== buffered.length - 1 || reply === undefined || reply.version !== version) {
      protocolFailure();
      return;
    }
    buffered = Buffer.alloc(0);
    receivedReadiness = true;
    Deferred.doneUnsafe(ready, Effect.succeed(reply));
  });
  // The helper decodes the wire frame back to the provider's canonical Basic-auth value.
  child.stdin.write(`${passwordBytes.toString("hex")}\n`);

  const waitForExit = Deferred.await(exited).pipe(Effect.timeoutOption("5 seconds"));
  return {
    ready: Deferred.await(ready).pipe(
      Effect.flatMap((reply) => (available ? Effect.succeed(reply) : Effect.fail(unavailable))),
    ),
    lost: Deferred.await(lost),
    close: closeGate.withPermit(
      Effect.gen(function* () {
        if (confirmed) return;
        markLost();
        endInput();
        if (Option.isNone(yield* waitForExit)) {
          child.kill("SIGTERM");
          if (Option.isNone(yield* waitForExit)) {
            return yield* new SandboxProviderLaunchError({
              message: "The OpenShell OpenCode wrapper did not stop.",
            });
          }
        }
        // A stop issued before the wrapper exits can miss a launch still being created.
        yield* confirmStop;
        confirmed = true;
      }),
    ),
  };
};
