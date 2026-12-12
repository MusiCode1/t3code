import { expect, it } from "@effect/vitest";
import { AgentScope, wrapProviderAgent } from "@t3tools/shared/AgentScope";
import * as Effect from "effect/Effect";
import * as ProcessRunner from "../processRunner.ts";
import * as AgentScopeLive from "./agentScope.ts";
import * as SandboxAgentScope from "./sandboxAgentScope.ts";

const helper = "/operator/bin/sandbox-helper";
const sandboxScope = SandboxAgentScope.make(
  helper,
  "/operator/state/boxes",
  AgentScope.defaultValue(),
  ProcessRunner.ProcessRunner.of({ run: () => Effect.die("Unexpected subprocess") }),
);

it("keeps the existing layer when OpenShell is disabled", () => {
  expect(SandboxAgentScope.layer(undefined)).toBe(AgentScopeLive.layer);
});

it.effect("uses one deterministic sandbox name for a thread's agent and terminal", () =>
  Effect.gen(function* () {
    const threadId = "../../thread/😃";
    const cwd = "/project with spaces";
    const env = {
      TERM: "xterm",
      CLAUDE_CODE_OAUTH_TOKEN: "fake token",
      T3_ACP_MCP_TOKEN: "fake bearer",
      PATH: "/a/host/path",
    };
    const agent = yield* wrapProviderAgent(sandboxScope, {
      command: "/operator/bin/claude",
      args: ["--example", "semi;colon"],
      name: "claude",
      provider: "claude",
      cwd,
      threadId,
      env,
    });
    const terminal = yield* sandboxScope.wrap({
      command: "/bin/bash",
      args: [],
      name: "terminal",
      cwd,
      terminalThreadId: threadId,
      env,
    });
    const box = SandboxAgentScope.sandboxName(threadId);
    expect(box).toMatch(/^t3-[0-9a-f]{16}$/);
    expect(SandboxAgentScope.sandboxName("other-thread")).not.toBe(box);
    expect(agent).toMatchObject({
      command: helper,
      args: [
        "exec",
        box,
        expect.any(String),
        "agent",
        "claude",
        cwd,
        "--env",
        "TERM=xterm",
        "--",
        "/operator/bin/claude",
        "--example",
        "semi;colon",
      ],
    });
    expect(terminal.args).toEqual([
      "exec",
      box,
      expect.any(String),
      "terminal",
      "-",
      cwd,
      "--env",
      "TERM=xterm",
      "--",
      "/bin/bash",
    ]);
  }),
);

it.effect("rejects shared provider processes and provider launches without a thread", () =>
  Effect.gen(function* () {
    const launch = {
      command: "/operator/bin/codex",
      args: ["app-server"],
      name: "codex",
      provider: "codex",
      cwd: "/project",
    } as const;
    for (const input of [launch, { ...launch, threadId: "thread", shared: true }]) {
      const error = yield* wrapProviderAgent(sandboxScope, input).pipe(Effect.flip);
      expect(error._tag).toBe("SandboxProviderLaunchError");
    }
  }),
);

it.effect("passes a non-thread launch to the original scope", () =>
  Effect.gen(function* () {
    expect(yield* sandboxScope.wrap({ command: "browser", args: ["a"], name: "preview" })).toEqual({
      command: "browser",
      args: ["a"],
    });
  }),
);
