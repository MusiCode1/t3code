import { TextGenerationError } from "@t3tools/contracts/git";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type {
  ProviderDriverCreateInput,
  ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import type { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import type { ProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as Effect from "effect/Effect";

import type { CursorSettings } from "../settings.ts";
import { buildInitialCursorProviderSnapshot } from "./status.ts";

/** Host credentials, probes, and text generation stay off: the OpenShell thread owns them. */
export const makeCursorSandboxInstance = Effect.fn("makeCursorSandboxInstance")(function* (
  {
    instanceId,
    displayName,
    accentColor,
    enabled,
    config,
  }: ProviderDriverCreateInput<CursorSettings>,
  driver: {
    readonly kind: ProviderDriverKind;
    readonly continuationIdentity: ProviderInstance["continuationIdentity"];
    readonly stampIdentity: ReturnType<typeof withInstanceIdentity>;
    readonly maintenance: ProviderMaintenanceCapabilities;
  },
) {
  const { continuationIdentity, stampIdentity } = driver;
  const effectiveConfig = { ...config, enabled } satisfies CursorSettings;
  const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
  const { makeCursorAdapter } = yield* Effect.promise(() => import("./adapter.ts"));
  const orchestrationAdapter = yield* makeCursorAdapter({
    instanceId,
    environment: {},
  }).pipe(
    Effect.mapError(
      (cause) =>
        new ProviderDriverError({
          driver: driver.kind,
          instanceId,
          detail: "Failed to build Grok Build orchestration adapter.",
          cause,
        }),
    ),
  );
  const launchConfigured = orchestrationAdapter.sandboxLaunch === true;
  const sandboxSnapshot = buildInitialCursorProviderSnapshot(effectiveConfig).pipe(
    Effect.map((draft) => {
      if (!enabled) return stampIdentity(draft);
      const models = draft.models.some((model) => model.slug === "auto")
        ? draft.models
        : [{ slug: "auto", name: "Auto", isCustom: false, capabilities: null }, ...draft.models];
      return stampIdentity({
        ...draft,
        installed: launchConfigured,
        status: launchConfigured ? "ready" : "warning",
        models: models.map((model) => ({ ...model, supportsTextGeneration: false })),
        message:
          typeof orchestrationAdapter.sandboxLaunch === "string"
            ? orchestrationAdapter.sandboxLaunch
            : "Grok Build checks credentials inside the OpenShell thread.",
      });
    }),
  );
  const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<CursorSettings>>({
    resolveMaintenance: () => Effect.succeed(driver.maintenance),
    getSettings: snapshotSettings.getSettings,
    streamSettings: snapshotSettings.streamSettings,
    haveSettingsChanged: haveProviderSnapshotSettingsChanged,
    initialSnapshot: () => sandboxSnapshot,
    checkProvider: sandboxSnapshot,
  }).pipe(
    Effect.mapError(
      (cause) =>
        new ProviderDriverError({
          driver: driver.kind,
          instanceId,
          detail: "Failed to build Grok Build snapshot.",
          cause,
        }),
    ),
  );
  return {
    instanceId,
    driverKind: driver.kind,
    continuationIdentity,
    displayName,
    accentColor,
    enabled,
    snapshot,
    snapshotForCwd: () => snapshot.getSnapshot,
    orchestrationAdapter,
    textGeneration: TextGenerationOperations.fromRunner("CursorSandbox", (input) =>
      Effect.fail(
        new TextGenerationError({
          operation: input.operation,
          detail: "Cursor SDK cannot generate text outside an isolated thread.",
        }),
      ),
    ),
  } satisfies ProviderInstance;
});
