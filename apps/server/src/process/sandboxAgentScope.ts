// @effect-diagnostics nodeBuiltinImport:off -- Names and launch identities use the host's crypto.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import {
  AgentScope,
  type AgentScopeLaunchInput,
  type AgentScopeShape,
  SandboxProviderLaunchError,
} from "@t3tools/shared/AgentScope";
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

  const launch = (
    input: AgentScopeLaunchInput,
    threadId: string,
    mode: "agent" | "terminal",
    provider: string,
  ) => {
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
        mode,
        provider,
        input.cwd ?? "",
        ...env,
        "--",
        input.command,
        ...input.args,
      ],
      unit: `openshell:${box}:${launchId}`,
    };
  };

  return {
    ...host,
    sandboxActive: true,
    sandboxClaudeConfigDir: (threadId) => NodePath.join(stateDir, sandboxName(threadId), "claude"),
    sandboxProviderLaunch: Effect.fn("SandboxAgentScope.sandboxProviderLaunch")(function* (input) {
      if (!input.threadId || input.shared === true || !input.cwd || !NodePath.isAbsolute(input.cwd)) {
        return yield* new SandboxProviderLaunchError({
          message: `OpenShell requires a dedicated thread and absolute workspace path for ${input.provider}.`,
        });
      }
      if (!NodePath.isAbsolute(input.command)) {
        return yield* new SandboxProviderLaunchError({
          message: `OpenShell requires a configured absolute executable path for ${input.provider}.`,
        });
      }
      return launch(input, input.threadId, "agent", input.provider);
    }),
    wrap: Effect.fn("SandboxAgentScope.wrap")(function* (input) {
      if (input.terminalThreadId !== undefined) {
        return launch(input, input.terminalThreadId, "terminal", "-");
      }
      if (input.threadId === undefined) return yield* host.wrap(input);
      return yield* Effect.die(
        new Error("Thread providers must use the OpenShell provider launch interface."),
      );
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
