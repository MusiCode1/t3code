import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  SandboxPermissionRequestInput,
  SandboxPermissionResult,
} from "@t3tools/contracts/sandboxPermissions";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Threads from "../../../orchestration-v2/ThreadManagementService.ts";
import { SandboxPermissions } from "../../../sandboxPermissions/SandboxPermissions.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const RequestPermissionsTool = Tool.make("t3_request_permissions", {
  description:
    "Ask the user in T3 Code for sandbox access. Before calling, identify all access the task will need and send one batch of items covering it, with a reason for each. Combine network endpoints, HTTP credential references, SSH destinations, vault item names, and mounts in that batch. Use credential names only. Do not send secret values. If an unforeseen requirement arises after approval, batch the additional items and explain why they were not requested earlier in followUpReason. Wait for the result and use only approved capabilities. A next_turn result means delivery is scheduled for a later turn.",
  parameters: SandboxPermissionRequestInput,
  success: SandboxPermissionResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    SandboxPermissions,
    Threads.ThreadManagementService,
  ],
}).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const SandboxPermissionsToolkit = Toolkit.make(RequestPermissionsTool);
