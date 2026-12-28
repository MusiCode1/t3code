import {
  SandboxPermissionResultCode,
  SandboxPermissionUnlockUrl,
} from "@t3tools/contracts/sandboxPermissions";
import type { SandboxPermissionItem } from "@t3tools/contracts/sandboxPermissions";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as ProcessRunner from "../processRunner.ts";
import { sandboxName } from "../process/sandboxAgentScope.ts";

const HelperReply = Schema.Union([
  Schema.Struct({ status: Schema.Literal("ok"), deliveryPath: Schema.optionalKey(Schema.String) }),
  Schema.Struct({ status: Schema.Literal("next_turn") }),
  Schema.Struct({
    status: Schema.Literal("error"),
    code: SandboxPermissionResultCode,
    actionUrl: Schema.optionalKey(SandboxPermissionUnlockUrl),
  }),
]);
const decodeReply = Schema.decodeUnknownOption(Schema.fromJsonString(HelperReply));
const encodeRequest = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const unknown = { status: "unknown" } as const;

export const make = Effect.fn("SandboxPermissionHelper.make")(function* (executable: string) {
  const runner = yield* ProcessRunner.ProcessRunner;
  return Effect.fn("SandboxPermissionHelper.call")(function* (input: {
    readonly operation: "apply" | "revoke" | "status";
    readonly threadId: string;
    readonly requestId: string;
    readonly item: SandboxPermissionItem;
  }) {
    const { operation, threadId, requestId, item } = input;
    const { reason: _reason, ...spec } = item.spec;
    const request = yield* encodeRequest({
      version: 1,
      operation,
      box: sandboxName(threadId),
      threadId,
      requestId,
      itemId: item.itemId,
      spec,
    }).pipe(Effect.option);
    if (Option.isNone(request)) return unknown;
    const result = yield* runner
      .run({
        command: executable,
        args: ["permission"],
        stdin: request.value + "\n",
        timeout: "45 seconds",
        maxOutputBytes: 4096,
      })
      .pipe(Effect.option);
    if (Option.isNone(result) || result.value.code !== 0 || result.value.stdoutInvalidUtf8) {
      return unknown;
    }
    const decoded = Option.getOrUndefined(decodeReply(result.value.stdout));
    if (decoded === undefined) return unknown;
    if (decoded.status !== "ok") return decoded;
    const deliveryDirectory =
      spec.type === "vaultItem"
        ? "vault"
        : spec.type === "httpSecret"
          ? "http"
          : spec.type === "ssh"
            ? "ssh"
            : undefined;
    if (operation === "revoke" || deliveryDirectory === undefined) {
      return decoded.deliveryPath === undefined ? decoded : unknown;
    }
    // Derive the only valid delivery location from the grant ID before accepting any output.
    return decoded.deliveryPath === `/run/t3-permissions/${deliveryDirectory}/${item.itemId}`
      ? decoded
      : unknown;
  });
});
