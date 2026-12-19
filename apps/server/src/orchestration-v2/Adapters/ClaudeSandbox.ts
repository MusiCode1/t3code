import type { SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  type AgentScopeShape,
  type AgentScopeCommand,
  SandboxProviderLaunchError,
  wrapProviderAgent,
} from "@t3tools/shared/AgentScope";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import { CLAUDE_PROVIDER, type ClaudeAgentSdkQueryOpenInput } from "./ClaudeAdapterSupport.ts";

export const isLaunchError = Schema.is(SandboxProviderLaunchError);
const CLAUDE_SCRIPT_EXTENSIONS = [".js", ".mjs", ".tsx", ".ts", ".jsx"];

export function sessionEnvironment(
  scope: AgentScopeShape,
  threadId: string,
  environment: NodeJS.ProcessEnv,
) {
  const config = scope.sandboxClaudeConfigDir?.(threadId);
  return config === undefined ? environment : { ...environment, CLAUDE_CONFIG_DIR: config };
}

export const checkFork = (scope: AgentScopeShape) =>
  scope.sandboxActive === true
    ? Effect.fail(
        new ProviderAdapter.ProviderAdapterProtocolError({
          driver: CLAUDE_PROVIDER,
          detail: "Native Claude forks are unavailable with OpenShell.",
        }),
      )
    : Effect.void;

export function prepareQuery(agentScope: AgentScopeShape, input: ClaudeAgentSdkQueryOpenInput) {
  const { mcpServers, settings: hostSettings, ...sdkOptions } = input.options;
  const binaryPath = sdkOptions.pathToClaudeCodeExecutable;
  const acceptsScope =
    binaryPath !== undefined && !CLAUDE_SCRIPT_EXTENSIONS.some((ext) => binaryPath.endsWith(ext));

  const sandboxed = agentScope.sandboxActive === true;
  if (sandboxed && (!acceptsScope || sdkOptions.spawnClaudeCodeProcess !== undefined)) {
    return new SandboxProviderLaunchError({
      message: "OpenShell requires a native Claude binary.",
    });
  }
  return {
    mcpServers,
    sdkOptions,
    // Settings can include an env block and are serialized into subprocess argv.
    settings: sandboxed || hostSettings === undefined ? {} : { settings: hostSettings },
    spawnOptions: (options: SpawnOptions, hostEnvironment: NodeJS.ProcessEnv) =>
      sandboxed ? { ...options, env: hostEnvironment } : options,
    stop: (unit: string | undefined) =>
      sandboxed && unit !== undefined ? agentScope.stop(unit) : Effect.void,
    // Only native binaries accept a wrapper. The SDK runs script entries through node.
    launch: (
      env: NodeJS.ProcessEnv,
    ): Effect.Effect<AgentScopeCommand | undefined, SandboxProviderLaunchError> =>
      acceptsScope
        ? wrapProviderAgent(agentScope, {
            command: binaryPath,
            args: [],
            name: "claude",
            provider: "claude",
            threadId: input.untracked ? undefined : input.threadId,
            cwd: sdkOptions.cwd,
            env,
          })
        : Effect.undefined,
  };
}
