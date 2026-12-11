import * as Schema from "effect/Schema";
import { IsoDateTime, PortSchema, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

const Id = Schema.String.check(Schema.isUUID());
const Explanation = TrimmedNonEmptyString.check(Schema.isMaxLength(1000));
const Host = Schema.String.check(
  Schema.isMaxLength(253),
  Schema.isPattern(
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/,
  ),
);
const AbsolutePath = Schema.String.check(
  Schema.isMaxLength(1024),
  Schema.isPattern(/^(?!.*\/\.{1,2}(?:\/|$))\/[^\x00-\x1f\x7f]*$/),
);
const HttpPath = AbsolutePath.check(Schema.isPattern(/^\/[a-zA-Z0-9._~/-]*$/));
const HttpRule = Schema.Struct({
  method: Schema.Literals(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]),
  path: HttpPath,
});
const HttpRules = Schema.Array(HttpRule).check(Schema.isMinLength(1), Schema.isMaxLength(12));
const ItemName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(160),
  Schema.isPattern(/^[^\x00-\x1f\x7f]+$/),
);
const endpoint = { host: Host, port: PortSchema, reason: Explanation };

export const SandboxPermissionSpec = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("network"),
    ...endpoint,
    httpRules: Schema.optionalKey(HttpRules),
  }),
  Schema.Struct({
    type: Schema.Literal("httpSecret"),
    ...endpoint,
    httpRules: HttpRules,
    itemName: ItemName,
  }),
  Schema.Struct({ type: Schema.Literal("ssh"), ...endpoint, itemName: ItemName }),
  Schema.Struct({ type: Schema.Literal("vaultItem"), itemName: ItemName, reason: Explanation }),
  Schema.Struct({
    type: Schema.Literal("mount"),
    path: AbsolutePath.check(Schema.isMinLength(2)),
    access: Schema.Literals(["read", "write"]),
    reason: Explanation,
  }),
]);
export type SandboxPermissionSpec = typeof SandboxPermissionSpec.Type;

export const MAX_SANDBOX_PERMISSION_ITEMS = 10;
const boundedItems = <S extends Schema.Top>(item: S) =>
  Schema.Array(item).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_SANDBOX_PERMISSION_ITEMS));

export const SandboxPermissionRequestInput = Schema.Struct({
  items: boundedItems(SandboxPermissionSpec),
  followUpReason: Schema.optionalKey(Explanation),
});
export type SandboxPermissionRequestInput = typeof SandboxPermissionRequestInput.Type;

export const SandboxPermissionItem = Schema.Struct({ itemId: Id, spec: SandboxPermissionSpec });
export type SandboxPermissionItem = typeof SandboxPermissionItem.Type;

export const SandboxPermissionRequest = Schema.Struct({
  threadId: ThreadId,
  requestId: Id,
  createdAt: IsoDateTime,
  expiresAt: IsoDateTime,
  followUpReason: Schema.optionalKey(Explanation),
  items: boundedItems(SandboxPermissionItem),
});
export type SandboxPermissionRequest = typeof SandboxPermissionRequest.Type;

export const SandboxPermissionResultCode = Schema.Literals([
  "unsupported",
  "target_not_allowed",
  "item_unavailable",
  "vault_locked",
  "helper_failed",
]);
export const SandboxPermissionUnlockUrl = Schema.String.check(
  Schema.isMaxLength(2048),
  Schema.isPattern(/^https:\/\/[a-z\d][^\s\\]*$/i),
);
export const SandboxPermissionItemResult = Schema.Struct({
  itemId: Id,
  outcome: Schema.Literals(["applied", "next_turn", "denied", "failed", "unknown"]),
  code: Schema.optionalKey(SandboxPermissionResultCode),
  deliveryPath: Schema.optionalKey(AbsolutePath),
  actionUrl: Schema.optionalKey(SandboxPermissionUnlockUrl),
});
export type SandboxPermissionItemResult = typeof SandboxPermissionItemResult.Type;

export const SandboxPermissionResult = Schema.Struct({
  requestId: Id,
  status: Schema.Literals(["completed", "expired", "cancelled"]),
  results: Schema.Array(SandboxPermissionItemResult),
  note: Schema.optionalKey(Explanation),
});
export type SandboxPermissionResult = typeof SandboxPermissionResult.Type;

export const SandboxPermissionGrant = Schema.Struct({
  requestId: Id,
  item: SandboxPermissionItem,
  outcome: Schema.Literals(["applied", "next_turn", "unknown"]),
  deliveryPath: Schema.optionalKey(AbsolutePath),
});
export type SandboxPermissionGrant = typeof SandboxPermissionGrant.Type;

export const SandboxPermissionState = Schema.Struct({
  threadId: ThreadId,
  pending: Schema.NullOr(SandboxPermissionRequest),
  grants: Schema.Array(SandboxPermissionGrant),
  lastResult: Schema.NullOr(SandboxPermissionResult),
});
export type SandboxPermissionState = typeof SandboxPermissionState.Type;

export const SandboxPermissionWatchInput = Schema.Struct({ threadId: ThreadId });
export const SandboxPermissionAnswerInput = Schema.Struct({
  threadId: ThreadId,
  requestId: Id,
  decisions: boundedItems(Schema.Struct({ itemId: Id, approved: Schema.Boolean })),
  note: Schema.optionalKey(Explanation),
});
export type SandboxPermissionAnswerInput = typeof SandboxPermissionAnswerInput.Type;

export const SandboxPermissionRevokeInput = Schema.Struct({
  threadId: ThreadId,
  requestId: Id,
  itemId: Id,
});
export type SandboxPermissionRevokeInput = typeof SandboxPermissionRevokeInput.Type;

export class SandboxPermissionError extends Schema.TaggedError<SandboxPermissionError>()(
  "SandboxPermissionError",
  {
    code: Schema.Literals([
      "disabled",
      "not_found",
      "pending",
      "follow_up_required",
      "rate_limited",
      "invalid_decisions",
      "expired",
      "helper_failed",
      "storage_failed",
    ]),
    message: Schema.String,
  },
) {}
