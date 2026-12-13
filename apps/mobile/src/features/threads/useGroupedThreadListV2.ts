import {
  buildEnvironmentThreadSections,
  environmentScopedKey,
} from "@t3tools/client-runtime/state/environment-grouping";
import { resolveOlderSettledScopes } from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentId } from "@t3tools/contracts";
import { useMemo, useState } from "react";

import type { HomeEnvironmentGroupingInput } from "../home/home-environment-grouping";
import {
  groupedOlderSettledPresentation,
  groupedSettledScopeKey,
  showMoreOlderSettled,
  useGroupedOlderSettledShelfGrowth,
  useGroupedOlderSettledShelves,
} from "../../state/olderSettledShelf";
import {
  buildThreadListV2Items,
  buildThreadListV2ListItems,
  THREAD_LIST_V2_SETTLED_INITIAL_COUNT,
  THREAD_LIST_V2_SETTLED_PAGE_COUNT,
  type GroupedThreadListV2ListItem,
} from "./threadListV2";

export function useGroupedThreadListV2(input: {
  readonly grouping: HomeEnvironmentGroupingInput | null;
  readonly activeCollapsedScopes?: ReadonlyArray<EnvironmentId | null> | undefined;
  readonly layout: Parameters<typeof buildThreadListV2Items>[0];
  readonly rows: Omit<Parameters<typeof buildThreadListV2ListItems>[0], "items">;
  readonly pinReorderEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly activeReorderEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly workingShelfEnabled: boolean;
}) {
  const {
    grouping,
    activeCollapsedScopes,
    layout,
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
        if (layout.settlementEnvironmentIds?.has(environmentId) !== true) return [];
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
              limits.get(groupedSettledScopeKey(scope)) ?? THREAD_LIST_V2_SETTLED_INITIAL_COUNT,
          };
        });
      }),
    [sections, grouping, layout.settlementEnvironmentIds, layout.projectRefs, searching, limits],
  );
  const shelfController = useGroupedOlderSettledShelves(scopeOptions);
  const { listedCounts, ...result } = useMemo(() => {
    const items: GroupedThreadListV2ListItem[] = [];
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
      const workingShelfExpanded =
        grouping?.preferences.workingExpanded?.includes(environmentId) ?? false;
      const snoozedShelfExpanded =
        grouping?.preferences.snoozedExpanded?.includes(environmentId) ?? false;
      const settledShelfExpanded =
        grouping?.preferences.settledExpanded?.includes(environmentId) ?? false;
      const sectionLayout = buildThreadListV2Items({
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
        settledLimit: request?.visibleCount ?? THREAD_LIST_V2_SETTLED_INITIAL_COUNT,
        isListedSettled: history.isListedSettled,
        unloadedSettledCount: history.unloadedSettledCount,
      });
      const pendingTasks = rows.pendingTasks.filter((task) => task.environmentId === environmentId);
      items.push({
        type: "v2-environment-header",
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

      const sectionItems = buildThreadListV2ListItems({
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
          item.type === "v2-active-shelf" ||
          item.type === "v2-working-shelf" ||
          item.type === "v2-snoozed-shelf" ||
          item.type === "v2-settled-shelf"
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
        const limit =
          request?.visibleCount ?? limits.get(key) ?? THREAD_LIST_V2_SETTLED_INITIAL_COUNT;
        // While offline, Show more can still reveal history already held by the client.
        if (request?.canRead || sectionLayout.listedSettledThreads.length > limit) {
          items.push({
            type: "v2-show-more",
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
            showMoreOlderSettled(history, () =>
              setLimits((current) =>
                new Map(current).set(
                  key,
                  (current.get(key) ?? THREAD_LIST_V2_SETTLED_INITIAL_COUNT) +
                    THREAD_LIST_V2_SETTLED_PAGE_COUNT,
                ),
              ),
            ),
          );
        }
      }
    }
    return { items, hasMatches, contentOnlyThreadKeys, showMoreByEnvironment, listedCounts };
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
  useGroupedOlderSettledShelfGrowth(shelfController, listedCounts);
  return result;
}
