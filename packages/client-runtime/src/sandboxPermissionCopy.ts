import { SandboxPermissionError } from "@t3tools/contracts/sandboxPermissions";
import type {
  SandboxPermissionItemResult,
  SandboxPermissionResult,
  SandboxPermissionRequest,
  SandboxPermissionState,
  SandboxPermissionSpec,
} from "@t3tools/contracts/sandboxPermissions";
import * as Schema from "effect/Schema";
import { mSource, msg, type M } from "gt-i18n";

export const sandboxPermissionCopy = {
  request: msg("Sandbox permission request"),
  title: msg("Sandbox permissions"),
  grants: msg("Granted sandbox permissions"),
  result: msg("Latest permission decision"),
  approve: msg("Approve selected"),
  deny: msg("Deny all"),
  revoke: msg("Revoke permission"),
  retry: msg("Reload permissions"),
  unlockVault: msg("Unlock Bitwarden"),
  applying: msg("Submitting permission decision…"),
  revoking: msg("Revoking permission…"),
  reconnecting: msg("Reconnecting to the permissions server…"),
  syncing: msg("Refreshing sandbox permissions…"),
  unavailable: msg("Could not load sandbox permissions."),
  readOnly: msg(
    "Your session can view these permissions. A session with permission to manage access can change them.",
  ),
  revoked: msg("Permission revoked."),
  completed: msg("Permission decision completed."),
  expired: msg("The permission request expired."),
  cancelled: msg("The permission request was cancelled."),
} as const;

const permissionKinds = {
  network: msg("Network access"),
  httpSecret: msg("HTTP secret"),
  ssh: msg("SSH access"),
  vaultItem: msg("Bitwarden item"),
  mount: msg("Folder access"),
};

const outcomeLabels = {
  applied: msg("Applied"),
  next_turn: msg("Applies next turn"),
  denied: msg("Denied"),
  failed: msg("Failed to apply"),
  unknown: msg("Application unconfirmed"),
};

const resultCodeLabels = {
  unsupported: msg("This permission is unsupported."),
  target_not_allowed: msg("The sandbox policy disallows this target."),
  item_unavailable: msg("The credential is unavailable."),
  vault_locked: msg("Bitwarden is locked. Unlock it and request the permission again."),
  helper_failed: msg("The sandbox could not apply the permission."),
};

export function sandboxPermissionDetails(spec: SandboxPermissionSpec, m: M = mSource) {
  const target =
    spec.type === "mount"
      ? spec.path
      : spec.type === "vaultItem"
        ? spec.itemName
        : `${spec.host}:${spec.port}`;
  return {
    kind: m(permissionKinds[spec.type]),
    target,
    credential: "host" in spec && "itemName" in spec ? spec.itemName : null,
    access:
      spec.type === "mount"
        ? m(spec.access === "read" ? msg("Read only") : msg("Read and write"))
        : null,
    rules:
      "httpRules" in spec
        ? Array.from(new Set((spec.httpRules ?? []).map(({ method, path }) => `${method} ${path}`)))
        : [],
    reason: spec.reason,
  };
}

export function sandboxPermissionResultDetail(
  result: Pick<SandboxPermissionItemResult, "outcome" | "code" | "deliveryPath">,
  m: M = mSource,
) {
  return {
    outcome: m(outcomeLabels[result.outcome]),
    detail: result.code ? m(resultCodeLabels[result.code]) : null,
    delivery:
      result.deliveryPath === undefined
        ? null
        : m(msg`Sandbox file ${{ path: result.deliveryPath }}`),
  };
}

export function sandboxPermissionResultRows(
  state: SandboxPermissionState,
  request: SandboxPermissionRequest | null,
  m: M = mSource,
) {
  const result = state.lastResult;
  if (result === null) return [];
  return result.results.map((item, index) => {
    const spec =
      request?.items.find(({ itemId }) => itemId === item.itemId)?.spec ??
      state.grants.find(
        (grant) => grant.requestId === result.requestId && grant.item.itemId === item.itemId,
      )?.item.spec;
    return {
      itemId: item.itemId,
      target: spec
        ? sandboxPermissionDetails(spec, m).target
        : m(msg`Permission ${{ number: index + 1 }}`),
      ...sandboxPermissionResultDetail(item, m),
    };
  });
}

export function sandboxPermissionResultTitle(
  status: SandboxPermissionResult["status"],
  m: M = mSource,
) {
  return m(sandboxPermissionCopy[status]);
}

export function sandboxPermissionError(
  operation: "answer" | "revoke",
  cause: unknown,
  m: M = mSource,
) {
  if (isSandboxPermissionError(cause)) {
    switch (cause.code) {
      case "disabled":
        return m(msg("Sandbox permissions are disabled on this server."));
      case "not_found":
        return m(msg("This permission or request is no longer available."));
      case "expired":
        return m(sandboxPermissionCopy.expired);
      case "invalid_decisions":
        return m(msg("The server could not accept this decision."));
      case "helper_failed":
        return m(msg("The sandbox did not confirm the permission change."));
      case "storage_failed":
        return m(msg("The server could not save the permission change."));
    }
  }
  return operation === "answer"
    ? m(
        msg(
          "Could not submit the permission decision. Check the latest status before trying again.",
        ),
      )
    : m(msg("Could not revoke the permission. Check the latest status before trying again."));
}

const isSandboxPermissionError = Schema.is(SandboxPermissionError);
