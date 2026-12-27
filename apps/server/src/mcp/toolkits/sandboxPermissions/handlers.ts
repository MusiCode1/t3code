import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import { SandboxPermissions } from "../../../sandboxPermissions/SandboxPermissions.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { SandboxPermissionsToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(SandboxPermissionsToolkit, {
  t3_request_permissions: McpToolAccess.actsAsCaller(
    Effect.fn("mcp.requestPermissions")(function* (input) {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      if (
        scope.sandboxReadOnly !== true ||
        scope.client !== undefined ||
        scope.thread === undefined
      ) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "This tool requires a sandbox-scoped agent credential.",
        });
      }
      const permissions = yield* SandboxPermissions;
      return yield* permissions.request(scope.thread, input).pipe(
        Effect.mapError(
          (error) =>
            new OrchestratorMcpFailure({
              code: "invalid_request",
              message: error.message,
            }),
        ),
      );
    }),
  ),
});
