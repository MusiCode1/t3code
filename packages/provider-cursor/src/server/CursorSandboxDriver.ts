import { TextGenerationError } from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import type { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import type { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import {
  haveProviderSnapshotSettingsChanged,
  type makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as Effect from "effect/Effect";
import type { CursorSettings } from "../settings.ts";
import { buildInitialCursorProviderSnapshot } from "./status.ts";

export const create = Effect.fn("CursorSandboxDriver.create")(function* ({
  instanceId,
  driverKind,
  continuationIdentity,
  displayName,
  accentColor,
  enabled,
  effectiveConfig,
  stampIdentity,
  snapshotSettings,
  maintenance,
}: Pick<
  ProviderInstance,
  "instanceId" | "driverKind" | "continuationIdentity" | "displayName" | "accentColor" | "enabled"
> & {
  readonly effectiveConfig: CursorSettings;
  readonly stampIdentity: ReturnType<typeof withInstanceIdentity>;
  readonly snapshotSettings: Effect.Success<
    ReturnType<typeof makeProviderSnapshotSettingsSource<CursorSettings>>
  >;
  readonly maintenance: ReturnType<typeof makeManualOnlyProviderMaintenanceCapabilities>;
}) {
  const { makeCursorAdapter } = yield* Effect.promise(() => import("./adapter.ts"));
  const orchestrationAdapter = yield* makeCursorAdapter({
    instanceId,
    environment: {},
  }).pipe(
    Effect.mapError(
      (cause) =>
        new ProviderDriverError({
          driver: driverKind,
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
    resolveMaintenance: () => Effect.succeed(maintenance),
    getSettings: snapshotSettings.getSettings,
    streamSettings: snapshotSettings.streamSettings,
    haveSettingsChanged: haveProviderSnapshotSettingsChanged,
    initialSnapshot: () => sandboxSnapshot,
    checkProvider: sandboxSnapshot,
  }).pipe(
    Effect.mapError(
      (cause) =>
        new ProviderDriverError({
          driver: driverKind,
          instanceId,
          detail: "Failed to build Grok Build snapshot.",
          cause,
        }),
    ),
  );
  return {
    instanceId,
    driverKind: driverKind,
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
