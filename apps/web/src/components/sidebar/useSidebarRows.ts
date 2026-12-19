import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useState } from "react";
import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { sidebarListItemId, type SidebarListItem, type SidebarSection } from "../Sidebar.logic";
import { useSidebarDrafts } from "./SidebarDraftBlock";
import { useSidebarOutlines } from "./SidebarThreadGroup";
import type { useSidebarScope } from "./useSidebarScope";
import { threadShellKey, type useSidebarThreads } from "./useSidebarThreads";

const EMPTY_DRAFT_IDS: readonly DraftId[] = [];

type Sections = ReturnType<typeof useSidebarThreads>["sections"];

function visibleRows(input: {
  sections: Sections;
  outlines: ReturnType<typeof useSidebarOutlines>["outlines"];
  routeRowThreadKey: string | null;
  isSearchingThreads: boolean;
  draftIds: readonly DraftId[];
  draftSessions: ReturnType<typeof useComposerDraftStore.getState>["draftThreadsByThreadKey"];
}) {
  const { sections, outlines, routeRowThreadKey, isSearchingThreads, draftIds, draftSessions } =
    input;
  return sections.map((section) => ({
    ...section,
    items: section.items.flatMap((item): SidebarListItem[] => {
      if (item.kind !== "thread") return [item];
      const outline = outlines.get(item.key);
      if (outline === undefined) return [item];
      const group = outline.group.id;
      return [
        ...(threadShellKey(outline.members[0]!) === item.key
          ? [
              {
                kind: "group" as const,
                key: outline.id,
                section: item.section,
                group,
                ...(outline.collapsed ? { collapsed: true as const } : {}),
              },
            ]
          : []),
        {
          ...item,
          group,
          ...(outline.collapsed && item.key !== routeRowThreadKey ? { hidden: true as const } : {}),
        },
      ];
    }),
    draftIds:
      isSearchingThreads || section.collapsed
        ? EMPTY_DRAFT_IDS
        : draftIds.filter(
            (id) => section.id === null || draftSessions[id]?.environmentId === section.id,
          ),
  }));
}

function useListLayout(
  visibleSections: ReturnType<typeof visibleRows>,
  draftIds: readonly DraftId[],
  showEmptyState: boolean,
) {
  const sidebarListItemsFresh = visibleSections.flatMap((section) => section.items);
  // Preserve the list while streamed updates leave order unchanged to retain row memoization.
  const sidebarListItemsKey = sidebarListItemsFresh
    .map((item) =>
      item.kind === "marker"
        ? sidebarListItemId(item)
        : item.section +
          ":" +
          item.key +
          (item.kind === "thread" && item.group
            ? ":" + item.group + (item.hidden ? ":hidden" : "")
            : item.kind === "group" && item.collapsed
              ? ":collapsed"
              : ""),
    )
    .join("\n");
  const [sidebarListItemsState, setSidebarListItems] = useState(sidebarListItemsFresh);
  const [sidebarListItemsKeyState, setSidebarListItemsKeyState] = useState(sidebarListItemsKey);
  let sidebarListItems = sidebarListItemsState;
  if (sidebarListItemsKeyState !== sidebarListItemsKey) {
    setSidebarListItemsKeyState(sidebarListItemsKey);
    setSidebarListItems(sidebarListItemsFresh);
    // Update the local list too; threadByKey already omits rows moved into collapsed shelves.
    sidebarListItems = sidebarListItemsFresh;
  }
  // Only order, section, or draft changes need layout reads and motion.
  const listMotionLayoutKey = [
    sidebarListItemsKey,
    visibleSections
      .map((section) =>
        JSON.stringify([
          section.id,
          section.collapsed,
          section.projectFolders?.map((folder) => [
            folder.group.projectKey,
            folder.collapsed,
            folder.canShowLess,
            folder.threads.map(threadShellKey),
          ]),
          section.draftIds,
        ]),
      )
      .join("\n"),
    draftIds.join("\n"),
  ].join("\0");
  const shelfLayoutKey = [
    ...visibleSections.map((section) =>
      [
        section.id,
        section.active.expanded,
        section.working.expanded,
        section.snoozed.expanded,
        section.settled.expanded,
      ].join(":"),
    ),
    showEmptyState,
  ].join(":");

  return { sidebarListItems, listMotionLayoutKey, shelfLayoutKey };
}

export function useSidebarRows(input: {
  sections: Sections;
  scope: ReturnType<typeof useSidebarScope>;
  threads: readonly EnvironmentThreadShell[];
  routeRowThreadKey: string | null;
  routeDraftIdForRows: string | null;
  draftTerminalLabels: ReadonlyMap<string, string>;
  isSearchingThreads: boolean;
  threadSearchResults: readonly EnvironmentThreadShell[];
  threadSearchResultKeys: readonly string[];
  dragThreadByKey: ReadonlyMap<string, EnvironmentThreadShell>;
}) {
  const {
    sections,
    scope,
    threads,
    routeRowThreadKey,
    routeDraftIdForRows,
    draftTerminalLabels,
    isSearchingThreads,
    threadSearchResults,
    threadSearchResultKeys,
    dragThreadByKey,
  } = input;
  const {
    grouping,
    scopedProjectKeys,
    selectedEnvironmentId: visibleEnvironmentId,
  } = scope.threadFilters;
  const groupedByEnvironment = grouping.kind === "grouped";
  const { scopedProjectGroups } = scope.menu;
  const { outlines, groupOutlines, toggleGroup } = useSidebarOutlines({
    sections: sections.flatMap(
      (section): ReadonlyArray<readonly [SidebarSection, readonly EnvironmentThreadShell[]]> =>
        section.collapsed
          ? []
          : [
              ["pinned", section.pinnedThreads],
              [
                "active",
                section.projectFolders === null && section.active.expanded
                  ? section.activeThreads
                  : [],
              ],
              ["working", section.visibleWorkingThreads],
              ["snoozed", section.visibleSnoozedThreads],
              ["settled", section.renderedSettledThreads],
            ],
    ),
    scopedByEnvironment: groupedByEnvironment,
    routeKey: routeRowThreadKey,
    settledThreads: sections.flatMap((section) => section.settledThreads),
    loadedThreads: threads,
  });
  const { draftIds, routeDraftComposer } = useSidebarDrafts(
    scopedProjectKeys,
    routeDraftIdForRows,
    draftTerminalLabels,
    visibleEnvironmentId,
  );
  const draftSessions = useComposerDraftStore((store) => store.draftThreadsByThreadKey);

  const visibleSections = visibleRows({
    sections,
    outlines,
    routeRowThreadKey,
    isSearchingThreads,
    draftIds,
    draftSessions,
  });
  const listedDraftIds = visibleSections.flatMap((section) => section.draftIds);
  const draftIdByRowKey = new Map<string, DraftId>(listedDraftIds.map((id) => [`draft:${id}`, id]));

  const orderedRowKeys = isSearchingThreads
    ? threadSearchResultKeys
    : visibleSections.flatMap((section) => [
        ...section.draftIds.map((id) => `draft:${id}`),
        ...section.items.flatMap((item) =>
          item.kind === "thread" && !item.hidden ? [item.key] : [],
        ),
      ]);
  const orderedThreadKeys = orderedRowKeys.filter((key) => !draftIdByRowKey.has(key));
  const visibleSearchThreads = new Map(
    threadSearchResults.map((thread) => [threadShellKey(thread), thread]),
  );
  const threadByKey = new Map(
    orderedThreadKeys.flatMap((key) => {
      const thread = (isSearchingThreads ? visibleSearchThreads : dragThreadByKey).get(key);
      return thread === undefined ? [] : [[key, thread] as const];
    }),
  );
  const hasProjectFolders = sections.some((section) => (section.projectFolders?.length ?? 0) > 0);
  const settledCount = sections.reduce((total, section) => total + section.settledCount, 0);
  const canShowEmptyState =
    !groupedByEnvironment &&
    !isSearchingThreads &&
    !hasProjectFolders &&
    sections.every((section) => section.count === 0) &&
    (settledCount === 0 || scopedProjectGroups.length > 0);
  const showEmptyState = canShowEmptyState && draftIds.length === 0;

  const layout = useListLayout(visibleSections, draftIds, showEmptyState);
  return {
    ...layout,
    outlines,
    groupOutlines,
    toggleGroup,
    visibleSections,
    routeDraftComposer,
    listedDraftIds,
    draftIdByRowKey,
    orderedRowKeys,
    orderedThreadKeys,
    threadByKey,
    settledCount,
    showEmptyState,
    draftCount: draftIds.length,
  };
}
