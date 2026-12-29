import {
  buildEnvironmentThreadSections,
  environmentScopedKey,
} from "@t3tools/client-runtime/state/environment-grouping";
import {
  buildThreadListItems,
  buildThreadListRowItems,
  resolveOlderSettledScopes,
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
} from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { foldSearchQuery } from "@t3tools/shared/paletteSearch";
import { useMemo, useState } from "react";

import type { HomeEnvironmentGroupingInput } from "../home/home-environment-grouping";
import {
  groupedOlderSettledPresentation,
  groupedSettledScopeKey,
  useGroupedOlderSettledShelfGrowth,
  useGroupedOlderSettledShelves,
} from "../../state/groupedOlderSettledShelf";
import { showMoreOlderSettled } from "../../state/olderSettledShelf";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import type { GroupedThreadListRowItem } from "./threadList";

const NO_LISTED_COUNTS: ReadonlyMap<EnvironmentId, number> = new Map();
const EMPTY_GROUPED_LIST = {
  kind: "grouped" as const,
  items: [] as ReadonlyArray<GroupedThreadListRowItem>,
  hasMatches: false,
  hasUngroupedRows: false,
  contentOnlyThreadKeys: new Set<string>(),
  showMoreByEnvironment: new Map<EnvironmentId, () => void>(),
};

export function useGroupedThreadList(input: {
  readonly grouping: HomeEnvironmentGroupingInput | null;
  readonly activeCollapsedScopes?: ReadonlyArray<EnvironmentId | null> | undefined;
  readonly layout: Parameters<typeof buildThreadListItems>[0];
  readonly settlementEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly rows: Omit<Parameters<typeof buildThreadListRowItems<PendingNewTask>>[0], "items">;
  readonly pinReorderEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly activeReorderEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly workingShelfEnabled: boolean;
}) {
  const {
    grouping,
    activeCollapsedScopes,
    layout,
    settlementEnvironmentIds,
    rows,
    pinReorderEnvironmentIds,
    activeReorderEnvironmentIds,
    workingShelfEnabled,
  } = input;
  const [limits, setLimits] = useState<ReadonlyMap<string, number>>(() => new Map());
  const sections = useMemo(() => {
    if (grouping === null) return [];
    const result = buildEnvironmentThreadSections({
      enabled: true,
      selectedEnvironmentId: layout.environmentId,
      environments: grouping.environments,
      environmentOrder: [],
      collapsedEnvironmentIds: grouping.collapsed,
      threads: layout.threads,
    });
    return result.kind === "grouped" ? result.sections : [];
  }, [grouping, layout.environmentId, layout.threads]);
  const searching = layout.searchQuery.trim().length > 0;
  const scopeOptions = useMemo(
    () =>
      sections.flatMap(({ environment, collapsed }) => {
        const { environmentId, isConnected } = environment;
        if (!settlementEnvironmentIds.has(environmentId)) return [];
        return resolveOlderSettledScopes({
          environmentIds: [environmentId],
          projectRefs: layout.projectRefs,
        }).map((scope) => {
          const shelvesOpen =
            grouping?.preferences.settledExpanded?.includes(environmentId) === true;
          // Search can read cached settled rows without starting any paging.
          const expanded = !collapsed && (shelvesOpen || searching);
          return {
            scope,
            expanded,
            canRead: expanded && isConnected && !searching,
            visibleCount:
              limits.get(groupedSettledScopeKey(scope)) ?? THREAD_LIST_SETTLED_INITIAL_COUNT,
          };
        });
      }),
    [sections, grouping, settlementEnvironmentIds, layout.projectRefs, searching, limits],
  );
  const shelfController = useGroupedOlderSettledShelves(scopeOptions);
  const grouped = useMemo(() => {
    if (grouping === null) return null;
    const items: GroupedThreadListRowItem[] = [];
    const listedCounts = new Map<EnvironmentId, number>();
    const showMoreByEnvironment = new Map<EnvironmentId, () => void>();
    const contentOnlyThreadKeys = new Set<string>();
    let hasMatches = false;
    for (const { environment, threads, collapsed } of sections) {
      const { environmentId } = environment;
      const request = shelfController.requests.find(
        (entry) => entry.scope.environmentId === environmentId,
      );
      const shelf = shelfController.shelves.find(
        (entry) => entry.scope.environmentId === environmentId,
      );
      const history = groupedOlderSettledPresentation(shelf, request, threads);
      const { preferences } = grouping;
      const workingShelfExpanded = preferences.workingExpanded?.includes(environmentId) ?? false;
      const snoozedShelfExpanded = preferences.snoozedExpanded?.includes(environmentId) ?? false;
      const settledShelfExpanded = preferences.settledExpanded?.includes(environmentId) ?? false;
      const sectionLayout = buildThreadListItems({
        ...layout,
        threads,
        environmentId,
        activeShelfExpanded:
          activeCollapsedScopes === undefined
            ? undefined
            : !activeCollapsedScopes.includes(environmentId),
        workingShelfExpanded: !collapsed && workingShelfExpanded,
        snoozedShelfExpanded: !collapsed && snoozedShelfExpanded,
        settledShelfExpanded: !collapsed && settledShelfExpanded,
        settledLimit: request?.visibleCount ?? THREAD_LIST_SETTLED_INITIAL_COUNT,
        isListedSettled: history.isListedSettled,
        unloadedSettledCount: history.unloadedSettledCount,
      });
      const pendingTasks = rows.pendingTasks.filter((task) => task.environmentId === environmentId);
      items.push({
        type: "list-environment-header",
        key: environmentScopedKey(environmentId, "header"),
        environmentId,
        label: environment.label,
        connected: environment.isConnected,
        expanded: !collapsed,
        count: sectionLayout.nonSettledCount,
      });
      hasMatches =
        hasMatches ||
        pendingTasks.length > 0 ||
        (searching
          ? sectionLayout.items.length > 0
          : sectionLayout.nonSettledCount + sectionLayout.settledCount > 0);
      if (collapsed) continue;

      const sectionItems = buildThreadListRowItems({
        ...rows,
        ...sectionLayout,
        pinReorderEnvironmentIds,
        activeReorderEnvironmentIds,
        workingShelfEnabled,
        pendingTasks,
        workingShelfExpanded,
        snoozedShelfExpanded,
        settledShelfExpanded,
      });
      for (const item of sectionItems) {
        const key = environmentScopedKey(environmentId, item.key);
        if (
          item.type === "list-active-shelf" ||
          item.type === "list-working-shelf" ||
          item.type === "list-snoozed-shelf" ||
          item.type === "list-settled-shelf"
        ) {
          items.push({ ...item, key, environmentId });
        } else {
          items.push({ ...item, key });
        }
      }
      for (const key of sectionLayout.contentOnlyThreadKeys) contentOnlyThreadKeys.add(key);
      listedCounts.set(environmentId, sectionLayout.listedSettledThreads.length);
      if (!searching && settledShelfExpanded && sectionLayout.hiddenSettledCount > 0) {
        const scope = request?.scope;
        const key = groupedSettledScopeKey(scope ?? { environmentId, projectIds: null });
        const limit = request?.visibleCount ?? limits.get(key) ?? THREAD_LIST_SETTLED_INITIAL_COUNT;
        // While offline, Show more can still reveal history already held by the client.
        if (request?.canRead || sectionLayout.listedSettledThreads.length > limit) {
          items.push({
            type: "list-show-more",
            key: environmentScopedKey(environmentId, "show-more"),
            environmentId,
            hiddenCount: request?.canRead
              ? sectionLayout.hiddenSettledCount
              : sectionLayout.listedSettledThreads.length - limit,
            ...(history.loading
              ? { state: "loading" as const }
              : history.failed
                ? { state: "failed" as const }
                : {}),
          });
          showMoreByEnvironment.set(environmentId, () =>
            showMoreOlderSettled(history, history.failed, () =>
              setLimits((current) =>
                new Map(current).set(
                  key,
                  (current.get(key) ?? THREAD_LIST_SETTLED_INITIAL_COUNT) +
                    THREAD_LIST_SETTLED_PAGE_COUNT,
                ),
              ),
            ),
          );
        }
      }
    }
    // Home's Android scroll anchor used the flat rows built from an empty thread list in this mode.
    const hasUngroupedRows =
      rows.pendingTasks.length > 0 ||
      (foldSearchQuery(layout.searchQuery).length === 0 &&
        layout.projectFolders?.groups.some((group) => group.keepEmpty) === true);
    return {
      listedCounts,
      list: {
        kind: "grouped" as const,
        items,
        hasMatches,
        hasUngroupedRows,
        contentOnlyThreadKeys,
        showMoreByEnvironment,
      },
    };
  }, [
    sections,
    grouping,
    activeCollapsedScopes,
    layout,
    rows,
    pinReorderEnvironmentIds,
    activeReorderEnvironmentIds,
    workingShelfEnabled,
    shelfController.requests,
    shelfController.shelves,
    limits,
    searching,
  ]);
  useGroupedOlderSettledShelfGrowth(shelfController, grouped?.listedCounts ?? NO_LISTED_COUNTS);
  return grouped?.list ?? EMPTY_GROUPED_LIST;
}
