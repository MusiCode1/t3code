import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { toolkitRegistration } from "../../McpHttpServer.ts";
import { SandboxPermissions } from "../../../sandboxPermissions/SandboxPermissions.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { permissionCaller } from "../../sandboxAccess.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { SandboxPermissionsToolkit } from "./tools.ts";

const layer = McpToolAccess.toLayer(SandboxPermissionsToolkit, {
  t3_request_permissions: McpToolAccess.actsAsCaller(
    Effect.fn("mcp.requestPermissions")(function* (input) {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const caller = permissionCaller(scope);
      if (caller === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "This tool requires a sandbox-scoped agent credential.",
        });
      }
      const permissions = yield* SandboxPermissions;
      return yield* permissions.request(caller, input).pipe(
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

export const registration = (register: typeof toolkitRegistration) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const permissions = yield* Effect.serviceOption(SandboxPermissions);
      return Option.isNone(permissions)
        ? Layer.empty
        : register(SandboxPermissionsToolkit, layer).pipe(
            Layer.provide(Layer.succeed(SandboxPermissions, permissions.value)),
          );
    }),
  );
