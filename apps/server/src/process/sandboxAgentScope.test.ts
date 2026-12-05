import { expect, it } from "@effect/vitest";
import { AgentScope } from "@t3tools/shared/AgentScope";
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
    const agent = yield* sandboxScope.wrap({
      command: "claude",
      args: ["--example", "semi;colon"],
      name: "claude",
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
        cwd,
        "--env",
        "TERM=xterm",
        "--",
        "claude",
        "--example",
        "semi;colon",
      ],
    });
    expect(terminal.args).toEqual([
      "exec",
      box,
      expect.any(String),
      "terminal",
      cwd,
      "--env",
      "TERM=xterm",
      "--",
      "/bin/bash",
    ]);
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
