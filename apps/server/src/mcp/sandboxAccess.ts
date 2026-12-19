import {
  type OrchestrationV2ThreadShell,
  OrchestratorMcpFailure,
  type ThreadId,
} from "@t3tools/contracts";
import type { ProjectionTimelinePage } from "../orchestration-v2/ProjectionStore.ts";
import type { McpCapability, McpInvocationScope, McpThreadCaller } from "./McpInvocationContext.ts";

export function credentialAccess(
  sandboxReadOnly: boolean | undefined,
  capabilities: ReadonlySet<McpCapability> | undefined,
  browserToolsAvailable: boolean,
) {
  if (sandboxReadOnly === true) {
    return { sandboxReadOnly: true, capabilities: new Set<McpCapability>(["orchestration"]) };
  }
  return {
    capabilities: new Set<McpCapability>([
      "orchestration",
      "worktree",
      "pull-requests",
      "issues",
      ...(capabilities ?? (browserToolsAvailable ? (["preview"] as const) : [])),
    ]),
  };
}

export const allowsTool = (method: string, target: string) =>
  (method === "tools/list" || method === "tools/call") &&
  (target === "t3_thread_read" || target === "t3_request_permissions");

export const permissionCaller = (scope: McpInvocationScope) =>
  scope.sandboxReadOnly === true && scope.client === undefined ? scope.thread : undefined;

// Background subagents can still use MCP, but a permission request belongs to an active run.
export const permissionRun = (
  thread: Pick<OrchestrationV2ThreadShell, "archivedAt" | "activeRunId" | "providerInstanceId">,
  caller: McpThreadCaller,
) =>
  thread.archivedAt === null && thread.providerInstanceId === caller.providerInstanceId
    ? thread.activeRunId
    : null;

export const threadReadFailure = (scope: McpInvocationScope, threadId: ThreadId) =>
  scope.sandboxReadOnly === true && scope.thread?.threadId !== threadId
    ? new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "An OpenShell sandbox can only read its own thread.",
      })
    : undefined;

export function readableTimeline(
  scope: McpInvocationScope,
  threadId: ThreadId,
  page: ProjectionTimelinePage,
): ProjectionTimelinePage & {
  readonly firstPosition?: number | undefined;
  readonly lastPosition?: number | undefined;
} {
  if (scope.sandboxReadOnly !== true) return page;
  // An entirely inherited page must still advance the cursor in either direction.
  return {
    ...page,
    items: page.items.filter((row) => row.sourceThreadId === threadId),
    firstPosition: page.items[0]?.position,
    lastPosition: page.items.at(-1)?.position,
  };
}
