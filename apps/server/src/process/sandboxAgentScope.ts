// oxlint-disable effecttsgo/node-builtin-import -- Sandbox names and launch identities use the host's crypto.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import {
  AgentScope,
  type AgentScopeLaunchInput,
  type AgentScopeShape,
  type SandboxOpenCodeLaunchInput,
  type SandboxOpenCodeLease,
  SandboxProviderLaunchError,
} from "@t3tools/shared/AgentScope";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as ProcessRunner from "../processRunner.ts";
import * as AgentScopeLive from "./agentScope.ts";
import * as ProviderProcesses from "./providerProcesses.ts";
import * as SandboxOpenCode from "./sandboxOpenCode.ts";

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
const isSandboxProviderLaunchError = Schema.is(SandboxProviderLaunchError);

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
  configuredOpenCodeVersion?: string,
): AgentScopeShape => {
  const control = Effect.fn("SandboxAgentScope.control")(function* (
    operation: "stop" | "kill" | "delete" | "opencode-stop",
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

  const openCodeVersion = SandboxOpenCode.pinnedVersion(configuredOpenCodeVersion);
  const openCodeBinary = NodePath.join(stateDir, "provider-runtime", "opencode");
  const openCodeLeases = new Map<string, SandboxOpenCodeLease>();
  const changingBoxes = new Set<string>();
  const sandboxOpenCode =
    openCodeVersion === undefined || !NodePath.isAbsolute(openCodeBinary)
      ? undefined
      : ({
          pinnedVersion: (binaryPath: string) =>
            binaryPath === openCodeBinary ? openCodeVersion : undefined,
          launch: Effect.fn("SandboxAgentScope.launchOpenCode")(function* (
            input: SandboxOpenCodeLaunchInput,
          ) {
            if (input.threadId.trim().length === 0 || input.binaryPath !== openCodeBinary) {
              return yield* new SandboxProviderLaunchError({
                message: "OpenShell requires a dedicated thread and its pinned OpenCode binary.",
              });
            }
            const box = sandboxName(input.threadId);
            return yield* Effect.try({
              try: () => {
                if (openCodeLeases.has(box) || changingBoxes.has(box)) {
                  throw new SandboxProviderLaunchError({
                    message:
                      "The previous OpenShell operation must finish before launching OpenCode.",
                  });
                }
                const lease: SandboxOpenCodeLease = SandboxOpenCode.start(
                  helper,
                  box,
                  input,
                  openCodeVersion,
                  control("opencode-stop", box, input.launchId).pipe(
                    Effect.mapError(({ message }) => new SandboxProviderLaunchError({ message })),
                    Effect.tap(() =>
                      Effect.sync(() => {
                        if (openCodeLeases.get(box) === lease) openCodeLeases.delete(box);
                      }),
                    ),
                  ),
                );
                openCodeLeases.set(box, lease);
                return lease;
              },
              catch: (error) =>
                isSandboxProviderLaunchError(error)
                  ? error
                  : new SandboxProviderLaunchError({
                      message: "Could not start the OpenShell OpenCode wrapper.",
                    }),
            });
          }, Effect.uninterruptible),
        } satisfies NonNullable<AgentScopeShape["sandboxOpenCode"]>);

  const controlBox = (operation: "kill" | "delete", box: string) =>
    sandboxOpenCode === undefined
      ? control(operation, box)
      : Effect.acquireUseRelease(
          Effect.suspend(() => {
            if (changingBoxes.has(box)) {
              return Effect.fail(
                new OpenShellControlError({
                  message: `An OpenShell lifecycle operation is already running for ${box}.`,
                }),
              );
            }
            changingBoxes.add(box);
            return Effect.void;
          }),
          () =>
            (openCodeLeases.get(box)?.close ?? Effect.void).pipe(
              Effect.andThen(control(operation, box)),
            ),
          () =>
            Effect.sync(() => {
              changingBoxes.delete(box);
            }),
        );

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
    ...(sandboxOpenCode === undefined ? {} : { sandboxOpenCode }),
    sandboxClaudeConfigDir: (threadId) => NodePath.join(stateDir, sandboxName(threadId), "claude"),
    sandboxProviderLaunch: Effect.fn("SandboxAgentScope.sandboxProviderLaunch")(function* (input) {
      if (
        !input.threadId ||
        input.shared === true ||
        !input.cwd ||
        !NodePath.isAbsolute(input.cwd)
      ) {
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
      controlBox("kill", sandboxName(threadId)).pipe(
        Effect.as(true),
        Effect.catch((error) => Effect.logWarning(error.message).pipe(Effect.as(false))),
      ),
    deleteThreadSandbox: (threadId) => controlBox("delete", sandboxName(threadId)),
    oomKilled: () => Effect.succeed(false),
    controlGroups: Effect.undefined,
  };
};

export const layer = (
  config:
    | {
        readonly helper: string;
        readonly stateDir: string;
        readonly openCodeVersion?: string | undefined;
      }
    | undefined,
) =>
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
            config.openCodeVersion,
          );
        }),
      ).pipe(Layer.provide(ProcessRunner.layer), Layer.provideMerge(ProviderProcesses.layer));
