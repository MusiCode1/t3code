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
import { useMessages } from "gt-react-native";
import { useContext, useState } from "react";
import { Linking, Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText, ContentText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { connectionAtomRuntime } from "../../connection/runtime";
import { cn } from "../../lib/cn";

const permissions = createSandboxPermissionAtoms(connectionAtomRuntime);

function ItemDetails({ spec }: { spec: SandboxPermissionSpec }) {
  const details = sandboxPermissionDetails(spec, useMessages());
  return (
    <View className="min-w-0 flex-1 gap-0.5">
      <AppText className="text-sm font-t3-semibold text-foreground">{details.kind}</AppText>
      <ContentText className="text-sm text-foreground">{details.target}</ContentText>
      {details.credential ? (
        <ContentText className="text-sm text-foreground">{details.credential}</ContentText>
      ) : null}
      {details.access ? (
        <AppText className="text-sm text-foreground">{details.access}</AppText>
      ) : null}
      {details.rules.map((rule) => (
        <ContentText className="text-xs text-foreground" key={rule}>
          {rule}
        </ContentText>
      ))}
      <ContentText className="text-xs text-foreground-muted">{details.reason}</ContentText>
    </View>
  );
}

export function SandboxPermissions({ threadRef }: { threadRef: ScopedThreadRef }) {
  const view = useAtomValue(permissions.panelAtom(threadRef));
  const refresh = useAtomRefresh(permissions.watchAtom(threadRef));
  const registry = useContext(RegistryContext);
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
    <View className="mx-3.5 my-1 gap-2 rounded-2xl border border-border bg-card p-3">
      {pending ? (
        <AppText className="text-sm font-t3-bold text-foreground">{m(copy.request)}</AppText>
      ) : null}
      {status ? <Notice message={m(status)} /> : null}
      {view.sync === "unavailable" ? (
        <Button size="compact" label={m(copy.retry)} onPress={refresh} />
      ) : null}
      {view.revoked ? <Notice message={m(copy.revoked)} /> : null}
      {view.error ? (
        <Notice
          tone="danger"
          message={sandboxPermissionError(view.error.operation, view.error.cause, m)}
        />
      ) : null}
      {pending ? (
        <>
          <ScrollView className="max-h-44" keyboardShouldPersistTaps="handled" nestedScrollEnabled>
            {pending.followUpReason ? (
              <AppText className="mb-2 text-sm text-foreground-muted">
                {pending.followUpReason}
              </AppText>
            ) : null}
            {pending.items.map(({ itemId, spec }) => {
              const selected = view.selected.has(itemId);
              return (
                <Pressable
                  key={itemId}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: selected, disabled: !canAnswer }}
                  disabled={!canAnswer}
                  onPress={() => permissions.select(registry, threadRef, itemId)}
                  className="min-h-12 flex-row items-start gap-2 border-t border-border-subtle py-2"
                >
                  <View
                    className={cn(
                      "mt-0.5 size-5 items-center justify-center rounded border",
                      selected ? "border-primary bg-primary" : "border-input-border",
                    )}
                  >
                    {selected ? (
                      <SymbolView
                        name="checkmark"
                        size={13}
                        tintColorClassName="accent-primary-foreground"
                      />
                    ) : null}
                  </View>
                  <ItemDetails spec={spec} />
                </Pressable>
              );
            })}
          </ScrollView>
          {view.canAnswer ? (
            <View className="flex-row flex-wrap gap-2">
              <Button
                size="compact"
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
                size="compact"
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
        <AppText className="text-xs text-foreground-muted">{m(copy.readOnly)}</AppText>
      ) : null}
      {vaultUnlockUrl ? (
        <Button
          size="compact"
          label={m(copy.unlockVault)}
          onPress={() => void Linking.openURL(vaultUnlockUrl)}
        />
      ) : null}
      {grants.length > 0 || lastResult ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded(!expanded)}
          className="min-h-10 flex-row items-center gap-2"
        >
          <SymbolView
            name={expanded ? "chevron.up" : "chevron.down"}
            size={14}
            tintColorClassName="accent-foreground"
          />
          <AppText className="font-t3-medium text-sm text-foreground">
            {grants.length > 0
              ? m(copy.grants)
              : lastResult
                ? sandboxPermissionResultTitle(lastResult.status, m)
                : m(copy.result)}
          </AppText>
        </Pressable>
      ) : null}
      {expanded ? (
        <ScrollView className="max-h-36" keyboardShouldPersistTaps="handled" nestedScrollEnabled>
          {grants.map((grant) => {
            const result = sandboxPermissionResultDetail(grant, m);
            return (
              <View key={grant.item.itemId} className="gap-1 border-t border-border-subtle py-2">
                <View className="flex-row">
                  <ItemDetails spec={grant.item.spec} />
                </View>
                <AppText className="text-xs text-foreground-muted">{result.outcome}</AppText>
                {result.delivery ? (
                  <AppText selectable className="text-xs text-foreground">
                    {result.delivery}
                  </AppText>
                ) : null}
                {view.canRevoke ? (
                  <Button
                    size="compact"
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
            <View className="gap-1 py-1">
              <AppText className="text-sm font-t3-semibold text-foreground">
                {sandboxPermissionResultTitle(lastResult.status, m)}
              </AppText>
              {sandboxPermissionResultRows(view.state, view.resultRequest, m).map((result) => {
                return (
                  <View key={result.itemId} className="gap-0.5">
                    <AppText className="text-sm font-t3-semibold text-foreground">
                      {result.target}
                    </AppText>
                    <AppText className="text-xs text-foreground-muted">{result.outcome}</AppText>
                    {result.detail ? (
                      <AppText className="text-xs text-foreground-muted">{result.detail}</AppText>
                    ) : null}
                    {result.delivery ? (
                      <AppText selectable className="text-xs text-foreground">
                        {result.delivery}
                      </AppText>
                    ) : null}
                  </View>
                );
              })}
            </View>
          ) : null}
        </ScrollView>
      ) : null}
    </View>
  );
}
