import { RegistryContext, useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  sandboxPermissionCopy as copy,
  sandboxPermissionDetails,
  sandboxPermissionError,
  sandboxPermissionResultDetail,
  sandboxPermissionResultRows,
  sandboxPermissionResultTitle,
} from "@t3tools/client-runtime/sandbox-permission-copy";
import {
  createSandboxPermissionAtoms,
  hasSandboxPermissionActivity,
} from "@t3tools/client-runtime/state/sandbox-permissions";
import type { SandboxPermissionSpec } from "@t3tools/contracts/sandboxPermissions";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages } from "gt-react";
import { ShieldCheckIcon } from "lucide-react";
import { useContext, useId } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { ComposerBanner } from "./ComposerBanner";

const permissions = createSandboxPermissionAtoms(connectionAtomRuntime);

function ItemDetails({ spec }: { spec: SandboxPermissionSpec }) {
  const details = sandboxPermissionDetails(spec, useMessages());
  return (
    <span className="flex min-w-0 flex-col gap-0.5 wrap-anywhere">
      <span className="font-medium">{details.kind}</span>
      <bdi>{details.target}</bdi>
      {details.credential ? <bdi>{details.credential}</bdi> : null}
      {details.access ? <span>{details.access}</span> : null}
      {details.rules.map((rule) => (
        <bdi key={rule} className="font-mono">
          {rule}
        </bdi>
      ))}
      <span dir="auto" className="whitespace-pre-wrap text-muted-foreground">
        {details.reason}
      </span>
    </span>
  );
}

export function SandboxPermissions({ threadRef }: { threadRef: ScopedThreadRef }) {
  const view = useAtomValue(permissions.panelAtom(threadRef));
  const refresh = useAtomRefresh(permissions.watchAtom(threadRef));
  const registry = useContext(RegistryContext);
  const m = useMessages();
  const id = useId();
  if (
    view === null ||
    (!hasSandboxPermissionActivity(view.state) &&
      view.busy === null &&
      !view.revoked &&
      view.error === null)
  )
    return null;

  const { pending, grants, lastResult } = view.state;
  const vaultUnlockUrl = lastResult?.results.find(
    (item) => item.code === "vault_locked",
  )?.actionUrl;
  const disabled = view.busy !== null || view.sync !== "ready";
  const canAnswer = !disabled && view.canAnswer;
  const canRevoke = !disabled && view.canRevoke;
  const status =
    view.busy === "answer"
      ? copy.applying
      : view.busy === "revoke"
        ? copy.revoking
        : view.sync === "ready"
          ? null
          : copy[view.sync];
  return (
    <ComposerBanner.Root detached density="spacious" className="mb-2" aria-labelledby={id}>
      <div className="flex items-center gap-2">
        <ShieldCheckIcon aria-hidden className="size-4 shrink-0" />
        <h2 id={id} className="font-semibold">
          {m(pending ? copy.request : copy.title)}
        </h2>
      </div>
      {status ? (
        <p role="status" className="mt-2 text-muted-foreground">
          {m(status)}
        </p>
      ) : null}
      {view.sync === "unavailable" ? (
        <div className="mt-2">
          <Button size="xs" variant="outline" onClick={refresh}>
            {m(copy.retry)}
          </Button>
        </div>
      ) : null}
      {view.revoked ? (
        <p role="status" className="mt-2">
          {m(copy.revoked)}
        </p>
      ) : null}
      {view.error ? (
        <p role="alert" className="mt-2 text-destructive">
          {sandboxPermissionError(view.error.operation, view.error.cause, m)}
        </p>
      ) : null}
      {pending ? (
        <>
          {pending.followUpReason ? (
            <p dir="auto" className="mt-2 whitespace-pre-wrap wrap-anywhere text-muted-foreground">
              {pending.followUpReason}
            </p>
          ) : null}
          <ul className="mt-2 max-h-[28dvh] space-y-2 overflow-auto">
            {pending.items.map(({ itemId, spec }) => (
              <li key={itemId}>
                <label className="flex items-start gap-2 rounded-md border p-2">
                  <Checkbox
                    checked={view.selected.has(itemId)}
                    disabled={!canAnswer}
                    onCheckedChange={() => permissions.select(registry, threadRef, itemId)}
                  />
                  <ItemDetails spec={spec} />
                </label>
              </li>
            ))}
          </ul>
          {view.canAnswer ? (
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={!canAnswer || view.selected.size === 0}
                onClick={() =>
                  void permissions.mutate(registry, threadRef, {
                    type: "answer",
                    requestId: pending.requestId,
                    denyAll: false,
                  })
                }
              >
                {m(copy.approve)}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!canAnswer}
                onClick={() =>
                  void permissions.mutate(registry, threadRef, {
                    type: "answer",
                    requestId: pending.requestId,
                    denyAll: true,
                  })
                }
              >
                {m(copy.deny)}
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
      {view.sync === "ready" &&
      ((pending && !view.canAnswer) || (grants.length > 0 && !view.canRevoke)) ? (
        <p className="mt-2 text-muted-foreground">{m(copy.readOnly)}</p>
      ) : null}
      {vaultUnlockUrl ? (
        <a
          className="mt-2 inline-block underline"
          href={vaultUnlockUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          {m(copy.unlockVault)}
        </a>
      ) : null}
      {grants.length > 0 || lastResult ? (
        <details className="mt-2">
          <summary className="cursor-pointer font-medium">
            {grants.length > 0
              ? m(copy.grants)
              : lastResult
                ? sandboxPermissionResultTitle(lastResult.status, m)
                : m(copy.result)}
          </summary>
          <div className="mt-2 max-h-[24dvh] space-y-2 overflow-auto">
            {grants.map((grant) => {
              const result = sandboxPermissionResultDetail(grant, m);
              return (
                <div
                  key={grant.item.itemId}
                  className="flex flex-wrap items-start justify-between gap-2 rounded-md border p-2"
                >
                  <div className="min-w-0 flex-1">
                    <ItemDetails spec={grant.item.spec} />
                    <p className="mt-1 wrap-anywhere">{result.outcome}</p>
                    {result.delivery ? (
                      <p dir="auto" className="wrap-anywhere">
                        {result.delivery}
                      </p>
                    ) : null}
                  </div>
                  {view.canRevoke ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!canRevoke}
                      onClick={() =>
                        void permissions.mutate(registry, threadRef, { type: "revoke", grant })
                      }
                    >
                      {m(copy.revoke)}
                    </Button>
                  ) : null}
                </div>
              );
            })}
            {lastResult ? (
              <div role="status" className="space-y-1">
                <p className="font-medium">{sandboxPermissionResultTitle(lastResult.status, m)}</p>
                <ul className="space-y-1">
                  {sandboxPermissionResultRows(view.state, view.resultRequest, m).map((result) => {
                    return (
                      <li key={result.itemId} className="wrap-anywhere">
                        <bdi className="font-medium">{result.target}</bdi>
                        <p>{result.outcome}</p>
                        {result.detail ? <p>{result.detail}</p> : null}
                        {result.delivery ? <p dir="auto">{result.delivery}</p> : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
          </div>
        </details>
      ) : null}
    </ComposerBanner.Root>
  );
}
