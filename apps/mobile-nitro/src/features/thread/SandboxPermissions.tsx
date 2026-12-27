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
import { useContext, useState } from "react";
import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";

import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { useMessages } from "../../i18n/messages.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { OpenLink } from "../../ui/OpenLink.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { Card, RequestError, RequestNote, RequestTitle } from "./RequestCards.tsx";

const permissions = createSandboxPermissionAtoms(connectionAtomRuntime);

function ItemDetails({ spec }: { spec: SandboxPermissionSpec }) {
  const details = sandboxPermissionDetails(spec, useMessages());
  const theme = useTheme();
  return (
    <View layout={{ flexGrow: 1, flexShrink: 1, gap: 2 }}>
      <Text fontSize={14} color={theme.foreground} fontWeight="bold">
        {details.kind}
      </Text>
      <Text fontSize={14} color={theme.foreground}>
        {details.target}
      </Text>
      {details.credential ? (
        <Text fontSize={14} color={theme.foreground}>
          {details.credential}
        </Text>
      ) : null}
      {details.access ? <RequestNote>{details.access}</RequestNote> : null}
      {details.rules.map((rule) => (
        <RequestNote key={rule}>{rule}</RequestNote>
      ))}
      <RequestNote>{details.reason}</RequestNote>
    </View>
  );
}

export function SandboxPermissions({ threadRef }: { threadRef: ScopedThreadRef }) {
  const view = useAtomValue(permissions.panelAtom(threadRef));
  const refresh = useAtomRefresh(permissions.watchAtom(threadRef));
  const registry = useContext(RegistryContext);
  const theme = useTheme();
  const m = useMessages();
  const [expanded, setExpanded] = useState(false);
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
    <Card>
      {pending ? <RequestTitle title={m(copy.request)} /> : null}
      {status ? <RequestNote>{m(status)}</RequestNote> : null}
      {view.sync === "unavailable" ? (
        <Button compact label={m(copy.retry)} onPress={refresh} />
      ) : null}
      {view.revoked ? <RequestNote>{m(copy.revoked)}</RequestNote> : null}
      {view.error ? (
        <RequestError message={sandboxPermissionError(view.error.operation, view.error.cause, m)} />
      ) : null}
      {pending ? (
        <>
          <ScrollView
            contentInsetAdjustmentBehavior="never"
            isNestedScrollingEnabled
            layout={{ maxHeight: 176 }}
          >
            <ScrollViewContent layout={{ gap: 6 }}>
              {pending.followUpReason ? <RequestNote>{pending.followUpReason}</RequestNote> : null}
              {pending.items.map(({ itemId, spec }) => (
                <Pressable
                  key={itemId}
                  onPress={() => {
                    if (canAnswer) permissions.select(registry, threadRef, itemId);
                  }}
                  layout={{
                    flexDirection: "row",
                    alignItems: "flex-start",
                    gap: 8,
                    minHeight: 44,
                    padding: 8,
                  }}
                  style={{ background: theme.subtleStrong, cornerRadius: 8 }}
                >
                  <Icon
                    name={view.selected.has(itemId) ? "checkmark.square.fill" : "square"}
                    size={21}
                    color={canAnswer ? theme.primaryText : theme.muted}
                  />
                  <ItemDetails spec={spec} />
                </Pressable>
              ))}
            </ScrollViewContent>
          </ScrollView>
          {view.canAnswer ? (
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <Button
                compact
                tone="primary"
                label={m(copy.approve)}
                disabled={!canAnswer || view.selected.size === 0}
                onPress={() =>
                  void permissions.mutate(registry, threadRef, {
                    type: "answer",
                    requestId: pending.requestId,
                    denyAll: false,
                  })
                }
              />
              <Button
                compact
                label={m(copy.deny)}
                disabled={!canAnswer}
                onPress={() =>
                  void permissions.mutate(registry, threadRef, {
                    type: "answer",
                    requestId: pending.requestId,
                    denyAll: true,
                  })
                }
              />
            </View>
          ) : null}
        </>
      ) : null}
      {view.sync === "ready" &&
      ((pending && !view.canAnswer) || (grants.length > 0 && !view.canRevoke)) ? (
        <RequestNote>{m(copy.readOnly)}</RequestNote>
      ) : null}
      {vaultUnlockUrl ? <OpenLink url={vaultUnlockUrl} label={m(copy.unlockVault)} /> : null}
      {grants.length > 0 || lastResult ? (
        <Button
          compact
          tone="text"
          label={
            grants.length > 0
              ? m(copy.grants)
              : lastResult
                ? sandboxPermissionResultTitle(lastResult.status, m)
                : m(copy.result)
          }
          icon={expanded ? "chevron.up" : "chevron.down"}
          onPress={() => setExpanded(!expanded)}
        />
      ) : null}
      {expanded ? (
        <ScrollView
          contentInsetAdjustmentBehavior="never"
          isNestedScrollingEnabled
          layout={{ maxHeight: 144 }}
        >
          <ScrollViewContent layout={{ gap: 8 }}>
            {grants.map((grant) => {
              const result = sandboxPermissionResultDetail(grant, m);
              return (
                <View
                  key={grant.item.itemId}
                  layout={{ gap: 4, padding: 8 }}
                  style={{ background: theme.subtleStrong, cornerRadius: 8 }}
                >
                  <ItemDetails spec={grant.item.spec} />
                  <RequestNote>{result.outcome}</RequestNote>
                  {result.delivery ? <RequestNote>{result.delivery}</RequestNote> : null}
                  {view.canRevoke ? (
                    <Button
                      compact
                      label={m(copy.revoke)}
                      disabled={!canRevoke}
                      onPress={() =>
                        void permissions.mutate(registry, threadRef, { type: "revoke", grant })
                      }
                    />
                  ) : null}
                </View>
              );
            })}
            {lastResult ? (
              <View layout={{ gap: 4 }}>
                <RequestTitle title={sandboxPermissionResultTitle(lastResult.status, m)} />
                {sandboxPermissionResultRows(view.state, view.resultRequest, m).map((result) => {
                  return (
                    <View key={result.itemId} layout={{ gap: 2 }}>
                      <Text fontSize={14} fontWeight="bold" color={theme.foreground}>
                        {result.target}
                      </Text>
                      <RequestNote>{result.outcome}</RequestNote>
                      {result.detail ? <RequestNote>{result.detail}</RequestNote> : null}
                      {result.delivery ? <RequestNote>{result.delivery}</RequestNote> : null}
                    </View>
                  );
                })}
              </View>
            ) : null}
          </ScrollViewContent>
        </ScrollView>
      ) : null}
    </Card>
  );
}
