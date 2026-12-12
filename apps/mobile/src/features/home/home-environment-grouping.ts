import { useAtomValue } from "@effect/atom-react";
import {
  orderEnvironmentsForGrouping,
  type EnvironmentGroupingEnvironment,
} from "@t3tools/client-runtime/state/environment-grouping";
import { DEFAULT_CLIENT_SETTINGS, type EnvironmentId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useMemo } from "react";
import { Platform } from "react-native";

import { environmentCatalog } from "../../connection/catalog";
import type { MessageResolver } from "../../i18n/messages";
import type { ThreadListEnvironmentGrouping } from "../../persistence/mobile-preferences";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { environmentPresentations } from "../../state/presentation";
import { useAtomCommand } from "../../state/use-atom-command";
import type { WorkspaceEnvironment } from "../../state/workspaceModel";
import { homeListFilterEnvironments } from "./home-list-filter-menu";
import { useHomeListOptions } from "./home-list-options";
import { buildHomeProjectFilterModel } from "./homeThreadList";

const environmentsAtom = Atom.make((get) =>
  orderEnvironmentsForGrouping(
    [...get(environmentCatalog.catalogValueAtom).entries].map(([environmentId, entry]) => ({
      environmentId,
      label: entry.target.label,
      enabled: entry.enabled,
      ...(entry.unsupportedReason === undefined
        ? {}
        : { unsupportedReason: entry.unsupportedReason }),
      isConnected:
        get(environmentPresentations.presentationAtom(environmentId))?.connectionState ===
        "connected",
    })),
    [],
  ),
);

const EMPTY_GROUPING: ThreadListEnvironmentGrouping = {};

export function useHomeEnvironmentGrouping() {
  const environments = useAtomValue(environmentsAtom);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const save = useAtomCommand(saveMobilePreferences);
  const loaded = AsyncResult.isSuccess(preferences);
  const grouping = loaded
    ? (preferences.value.threadListEnvironmentGrouping ?? EMPTY_GROUPING)
    : EMPTY_GROUPING;
  const enabled =
    loaded &&
    (preferences.value.sidebarEnvironmentGroupingEnabled ??
      DEFAULT_CLIENT_SETTINGS.sidebarEnvironmentGroupingEnabled);
  const updateGrouping = (
    transform: (current: ThreadListEnvironmentGrouping) => Partial<ThreadListEnvironmentGrouping>,
  ) => {
    if (!loaded) return;
    void save({
      transform: (preferences) => {
        const current = preferences.threadListEnvironmentGrouping ?? EMPTY_GROUPING;
        return { threadListEnvironmentGrouping: { ...current, ...transform(current) } };
      },
    });
  };
  return { environments, enabled, loaded, grouping, updateGrouping };
}

export interface HomeEnvironmentGroupingInput {
  readonly environments: ReadonlyArray<EnvironmentGroupingEnvironment>;
  readonly collapsed: ReadonlySet<EnvironmentId>;
  readonly preferences: ThreadListEnvironmentGrouping;
}

export function useHomeThreadListFilters(
  input: Pick<Parameters<typeof buildHomeProjectFilterModel>[0], "projects" | "threads"> & {
    readonly workspaceEnvironments: ReadonlyArray<WorkspaceEnvironment>;
  },
  resolve: MessageResolver,
) {
  const { projects, threads, workspaceEnvironments } = input;
  const { environments: catalog, enabled, grouping, updateGrouping } = useHomeEnvironmentGrouping();
  const orderedEnvironments = useMemo(
    () => orderEnvironmentsForGrouping(catalog, grouping.order ?? []),
    [catalog, grouping.order],
  );
  const environments = useMemo(
    () =>
      Platform.OS === "android"
        ? orderedEnvironments
        : homeListFilterEnvironments(workspaceEnvironments).map((environment) => ({
            ...environment,
            isConnected: environment.connectionState === "connected",
          })),
    [orderedEnvironments, workspaceEnvironments],
  );
  const availableEnvironmentIds = useMemo(
    () => new Set(environments.map((environment) => environment.environmentId)),
    [environments],
  );
  const { options, setSelectedEnvironmentId, setSelectedProjectKey } =
    useHomeListOptions(availableEnvironmentIds);
  const { selectedEnvironmentId, selectedProjectKey, projectGroupingMode } = options;
  const grouped =
    Platform.OS === "android" &&
    enabled &&
    selectedEnvironmentId === null &&
    orderedEnvironments.length >= 2;
  const environmentGrouping = useMemo(
    (): HomeEnvironmentGroupingInput | null =>
      grouped
        ? {
            environments: orderedEnvironments,
            collapsed: new Set(grouping.collapsed),
            preferences: grouping,
          }
        : null,
    [grouped, orderedEnvironments, grouping],
  );
  const projectFilter = useMemo(
    () =>
      buildHomeProjectFilterModel(
        {
          projects,
          threads,
          environments,
          grouped,
          environmentId: selectedEnvironmentId,
          projectGroupingMode,
          selectedProjectKey,
        },
        resolve,
      ),
    [
      projects,
      threads,
      environments,
      grouped,
      selectedEnvironmentId,
      projectGroupingMode,
      selectedProjectKey,
      resolve,
    ],
  );
  const toggleGrouping = (
    key: Exclude<keyof ThreadListEnvironmentGrouping, "order">,
    environmentId: EnvironmentId,
  ) =>
    updateGrouping((current) => {
      const ids = current[key] ?? [];
      return {
        [key]: ids.includes(environmentId)
          ? ids.filter((id) => id !== environmentId)
          : [...ids, environmentId],
      };
    });
  return {
    environments,
    searchEnvironmentIds: environments
      .filter(
        (environment) =>
          environment.isConnected &&
          (selectedEnvironmentId === null || selectedEnvironmentId === environment.environmentId) &&
          !environmentGrouping?.collapsed.has(environment.environmentId),
      )
      .map((environment) => environment.environmentId),
    environmentGrouping,
    toggleGrouping,
    projectFilter,
    options,
    setSelectedEnvironmentId,
    setSelectedProjectKey,
  };
}
