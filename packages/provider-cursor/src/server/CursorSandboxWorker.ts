import { SandboxProviderLaunchError } from "@t3tools/shared/AgentScope";
import * as Schema from "effect/Schema";
import type { CursorWorkerRequest } from "./CursorAgentSdkWorkerProtocol.ts";

export const isLaunchError = Schema.is(SandboxProviderLaunchError);
export interface Binding {
  readonly threadId: string;
  readonly apiKey: string | undefined;
}

export function takeBinding(env: NodeJS.ProcessEnv): Binding | undefined {
  const sandboxThreadId = env.T3CODE_CURSOR_SANDBOX_THREAD_ID;
  const sandbox =
    sandboxThreadId === undefined
      ? undefined
      : { threadId: sandboxThreadId, apiKey: env.CURSOR_API_KEY?.trim() };
  if (sandbox !== undefined) {
    delete env.CURSOR_API_KEY;
    delete env.GROK_BUILD_API_KEY;
  }

  return sandbox;
}

export function authorizeOpen(
  req: Extract<CursorWorkerRequest, { type: "open" }>,
  sandbox: Binding | undefined,
  sandboxOpened: boolean,
) {
  if (req.sandbox !== true && sandbox === undefined) return req.options;
  if (req.sandbox !== true || sandbox === undefined || sandbox.threadId !== req.threadId)
    return new SandboxProviderLaunchError({
      message: "The Cursor SDK worker is not bound to this OpenShell thread.",
    });
  if (!sandbox.apiKey)
    return new SandboxProviderLaunchError({
      message: "The OpenShell Cursor SDK worker is missing its provisioned credential.",
    });
  if (
    sandboxOpened ||
    req.options.apiKey !== undefined ||
    req.options.cloud !== undefined ||
    req.options.local?.store !== undefined ||
    typeof req.options.local?.cwd !== "string" ||
    (req.operation === "resume" && !req.agentId?.startsWith("agent-"))
  ) {
    return new SandboxProviderLaunchError({
      message:
        "OpenShell requires a single local Cursor session with in-box credentials and state.",
    });
  }
  return { ...req.options, apiKey: sandbox.apiKey };
}
