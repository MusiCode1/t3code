// @effect-diagnostics nodeBuiltinImport:off -- Names and launch identities use the host's crypto.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import { AgentScope, type AgentScopeShape } from "@t3tools/shared/AgentScope";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as ProcessRunner from "../processRunner.ts";
import * as AgentScopeLive from "./agentScope.ts";
import * as ProviderProcesses from "./providerProcesses.ts";

const forwardedEnvironment = [
  "COLORTERM",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "T3CODE_THREAD_ID",
  "CLAUDE_CODE_RESUME_INTERRUPTED_TURN",
  "CLAUDE_CODE_RESUME_REASON",
] as const;

const sandboxUnit = /^openshell:(t3-[0-9a-f]{16}):([0-9a-f-]{36})$/;

class OpenShellControlError extends Schema.TaggedError<OpenShellControlError>()(
  "OpenShellControlError",
  { message: Schema.String },
) {}

export function sandboxName(threadId: string): string {
  // OpenShell 0.1.9 accepts at most 19 characters, including the prefix.
  return "t3-" + NodeCrypto.createHash("sha256").update(threadId).digest("hex").slice(0, 16);
}

export const make = (
  helper: string,
  stateDir: string,
  host: AgentScopeShape,
  runner: ProcessRunner.ProcessRunner["Service"],
): AgentScopeShape => {
  const control = Effect.fn("SandboxAgentScope.control")(function* (
    operation: "stop" | "kill" | "delete",
    box: string,
    launchId?: string,
  ) {
    const failure = new OpenShellControlError({
      message: `OpenShell could not ${operation} ${box}.`,
    });
    const result = yield* runner
      .run({
        command: helper,
        args: [operation, box, ...(launchId === undefined ? [] : [launchId])],
        timeout: "45 seconds",
        maxOutputBytes: 16_384,
        outputMode: "truncate",
      })
      .pipe(Effect.mapError(() => failure));
    if (result.code !== 0) return yield* failure;
  });

  return {
    ...host,
    sandboxActive: true,
    sandboxClaudeConfigDir: (threadId) => NodePath.join(stateDir, sandboxName(threadId), "claude"),
    wrap: Effect.fn("SandboxAgentScope.wrap")(function* (input) {
      const threadId = input.terminalThreadId ?? input.threadId;
      if (threadId === undefined) return yield* host.wrap(input);
      if (input.terminalThreadId === undefined && input.name !== "claude") {
        return yield* Effect.die(new Error("This provider has no OpenShell launch support."));
      }
      const box = sandboxName(threadId);
      const launchId = NodeCrypto.randomUUID();
      const env = forwardedEnvironment.flatMap((name) => {
        const value = input.env?.[name];
        return value === undefined ? [] : ["--env", `${name}=${value}`];
      });
      return {
        command: helper,
        args: [
          "exec",
          box,
          launchId,
          input.terminalThreadId === undefined ? "agent" : "terminal",
          input.cwd ?? "",
          ...env,
          "--",
          input.command,
          ...input.args,
        ],
        unit: `openshell:${box}:${launchId}`,
      };
    }),
    stop: Effect.fn("SandboxAgentScope.stop")(function* (unit) {
      const match = sandboxUnit.exec(unit);
      if (match === null) return yield* host.stop(unit);
      yield* control("stop", match[1]!, match[2]!).pipe(
        Effect.catch((error) => Effect.logWarning(error.message)),
      );
    }),
    kill: (threadId) =>
      control("kill", sandboxName(threadId)).pipe(
        Effect.as(true),
        Effect.catch((error) => Effect.logWarning(error.message).pipe(Effect.as(false))),
      ),
    deleteThreadSandbox: (threadId) => control("delete", sandboxName(threadId)),
    oomKilled: () => Effect.succeed(false),
    controlGroups: Effect.undefined,
  };
};

export const layer = (config: { readonly helper: string; readonly stateDir: string } | undefined) =>
  config === undefined
    ? AgentScopeLive.layer
    : Layer.effect(
        AgentScope,
        Effect.gen(function* () {
          return make(
            config.helper,
            config.stateDir,
            yield* AgentScopeLive.make,
            yield* ProcessRunner.ProcessRunner,
          );
        }),
      ).pipe(Layer.provide(ProcessRunner.layer), Layer.provideMerge(ProviderProcesses.layer));
