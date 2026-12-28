import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  buildEnvironmentThreadSections,
  orderEnvironmentsForGrouping,
} from "@t3tools/client-runtime/state/environment-grouping";
import * as Schema from "effect/Schema";
import { useClientSettings } from "../../hooks/useSettings";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { environmentCatalog } from "../../connection/catalog";
import { useConnectedEnvironmentIds } from "../../state/environments";

const environmentIdList = Schema.Array(EnvironmentId);
const optionalEnvironmentId = Schema.NullOr(EnvironmentId);

export function useSidebarEnvironmentOrder() {
  const { entries } = useAtomValue(environmentCatalog.catalogValueAtom);
  const connectedEnvironmentIds = useConnectedEnvironmentIds();
  const connected = new Set(connectedEnvironmentIds);
  // The host connection registers after saved environments on reload.
  const catalogEntries = [...entries].sort(
    ([, left], [, right]) =>
      Number(right.target._tag === "PrimaryConnectionTarget") -
      Number(left.target._tag === "PrimaryConnectionTarget"),
  );
  const environments = catalogEntries.map(([environmentId, entry]) => ({
    environmentId,
    label: entry.target.label,
    enabled: entry.enabled,
    ...(entry.unsupportedReason === undefined
      ? {}
      : { unsupportedReason: entry.unsupportedReason }),
    isConnected: connected.has(environmentId),
  }));
  const [environmentOrder, setEnvironmentOrder] = useLocalStorage(
    "t3code:sidebar:environment-order",
    [],
    environmentIdList,
  );
  return {
    environments,
    connectedEnvironmentIds,
    environmentOrder,
    setEnvironmentOrder,
    orderedEnvironments: orderEnvironmentsForGrouping(environments, environmentOrder),
  };
}

export function useSidebarEnvironments(excludedEnvironmentIds: ReadonlySet<EnvironmentId>) {
  const order = useSidebarEnvironmentOrder();
  const isIncluded = ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    !excludedEnvironmentIds.has(environmentId);
  const environments = order.environments.filter(isIncluded);
  const orderedEnvironments = order.orderedEnvironments.filter(isIncluded);
  const enabled = useClientSettings((settings) => settings.sidebarEnvironmentGroupingEnabled);
  const [storedEnvironmentId, selectEnvironment] = useLocalStorage(
    "t3code:sidebar:environment",
    null,
    optionalEnvironmentId,
  );
  const [collapsed, setCollapsed] = useLocalStorage(
    "t3code:sidebar:collapsed-environments",
    [],
    environmentIdList,
  );
  const selectedEnvironmentId = orderedEnvironments.some(
    ({ environmentId }) => environmentId === storedEnvironmentId,
  )
    ? storedEnvironmentId
    : null;
  const groupThreads = <Thread extends { readonly environmentId: EnvironmentId }>(
    threads: readonly Thread[],
  ) =>
    buildEnvironmentThreadSections({
      enabled,
      selectedEnvironmentId,
      environments,
      environmentOrder: order.environmentOrder,
      collapsedEnvironmentIds: new Set(collapsed),
      threads,
    });

  return {
    ...order,
    environments,
    orderedEnvironments,
    connectedEnvironmentIds: order.connectedEnvironmentIds.filter(
      (id) => !excludedEnvironmentIds.has(id),
    ),
    selectedEnvironmentId,
    selectEnvironment,
    groupThreads,
    toggleEnvironment: (environmentId: EnvironmentId) =>
      setCollapsed((current) =>
        current.includes(environmentId)
          ? current.filter((id) => id !== environmentId)
          : [...current, environmentId],
      ),
  };
}
