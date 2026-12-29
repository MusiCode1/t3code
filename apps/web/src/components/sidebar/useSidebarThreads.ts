import type { DraftId, DraftThreadState } from "../../composerDraftStore";
import type { useSidebarOutlines } from "./SidebarThreadGroup";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  activeThreadsWhenCollapsed,
  type EnvironmentGrouping,
} from "@t3tools/client-runtime/state/environment-grouping";
import {
  createInboxReturnTracker,
  inboxActiveOrder,
  isThreadWorking,
  sortInboxThreadsByReturn,
} from "@t3tools/client-runtime/state/thread-inbox";
import {
  createMemoizedSettledThreadSorter,
  deriveThreadListShelves,
  partitionThreadList,
  PROJECT_FOLDER_PREVIEW_COUNT,
  resolveOlderSettledScopes,
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
} from "@t3tools/client-runtime/state/thread-list";
import { activeSortKeys, sortSettledThreads } from "@t3tools/client-runtime/state/thread-sort";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import * as Schema from "effect/Schema";
import { useState, useSyncExternalStore } from "react";
import { ENVIRONMENT_PROJECT_SCOPE_PREFIX } from "../../hooks/useSidebarProjectGroups";
import { useClientSettings } from "../../hooks/useSettings";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import {
  useOlderSettledShelves,
  useOlderSettledShelfGrowth,
} from "../../state/groupedOlderSettledShelf";
import { resolveProjectExpanded, useUiStateStore } from "../../uiStateStore";
import {
  applySidebarThreadDrop,
  groupSidebarThreadsByProject,
  orderItemsByPreferredIds,
  resolveSidebarReorderableThreadKeys,
  sidebarFolderExpansionKeys,
  useSnoozeWakeClock,
  type SidebarListItem,
  type SidebarSection,
} from "../Sidebar.logic";

const EMPTY_THREADS: readonly EnvironmentThreadShell[] = [];
const SETTLED_SHELF_EXPANDED_KEY = "t3code:sidebar:settled-expanded";
const SNOOZED_SHELF_EXPANDED_KEY = "t3code:sidebar:snoozed-expanded";
const WORKING_SHELF_EXPANDED_KEY = "t3code:sidebar:working-expanded";
const expandedShelfKeys = Schema.Array(Schema.String);
const activeShelfScopes = Schema.Array(Schema.NullOr(Schema.String));
const inboxReturns = createInboxReturnTracker();
const sortSettled = createMemoizedSettledThreadSorter<EnvironmentThreadShell>();

export function threadShellKey(thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

export type SidebarOptimisticDrop = {
  readonly key: string;
  readonly sourceSection: SidebarSection;
  readonly section: "pinned" | "active" | "settled";
  readonly occurredAt: string;
  readonly clearsSnooze: boolean;
  readonly order: readonly string[] | null;
  readonly keysAtDrop: ReadonlyMap<string, string | null>;
  readonly assignedKeys: ReadonlyMap<string, string>;
  readonly group?: { readonly from: string | null; readonly to: ThreadGroup | null };
};

interface SidebarRenamingRow {
  readonly key: string;
  readonly section: SidebarSection;
}

interface SidebarThreadPartitionInput {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  /** Tasks linked environments run for a listed thread; they show under it. */
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly serverConfigs: ReadonlySet<EnvironmentId>;
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
  readonly optimisticDrop: SidebarOptimisticDrop | null;
  readonly renamingRow: SidebarRenamingRow | null;
  readonly workingShelfEnabled: boolean;
  /** Boring mode: folders list active threads by the user's latest message. */
  readonly sortActiveBySend: boolean;
  // Snooze wakes and the Working shelf's exit grace depend on the clock, so the
  // precise snooze-wake tick and the inbox tracker's expiry version are inputs:
  // a new key repartitions without waking the root on every wall-clock minute.
  readonly clockKey: string;
}

const EMPTY_ORDER_KEYS: ReadonlyMap<string, string | null> = new Map();
const EMPTY_REORDERABLE_KEYS: ReadonlySet<string> = new Set();

export function deriveSidebarReorderKeys(input: {
  readonly enabled: boolean;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly activeThreads: readonly EnvironmentThreadShell[];
  readonly visibleThreads: readonly EnvironmentThreadShell[];
  readonly workingShelfEnabled: boolean;
  readonly inboxReturnAt: (thread: EnvironmentThreadShell) => number | undefined;
  readonly draggableThreadKeys: ReadonlySet<string>;
  readonly threadByKey: ReadonlyMap<string, EnvironmentThreadShell>;
  readonly operableEnvironments: ReadonlySet<EnvironmentId>;
}) {
  if (!input.enabled) {
    return {
      pinnedKeysById: EMPTY_ORDER_KEYS,
      activeKeysById: EMPTY_ORDER_KEYS,
      reorderableKeys: EMPTY_REORDERABLE_KEYS,
    };
  }
  const pinnedKeysById = new Map(
    input.threads.map((thread) => [threadShellKey(thread), thread.pinOrderKey ?? null] as const),
  );
  const activeKeysById = new Map<string, string | null>(
    input.threads.map((thread) => [threadShellKey(thread), thread.activeOrderKey ?? null] as const),
  );
  for (const [thread, key] of activeSortKeys(
    input.activeThreads,
    input.workingShelfEnabled ? inboxActiveOrder(input.inboxReturnAt) : undefined,
    input.visibleThreads,
  )) {
    activeKeysById.set(threadShellKey(thread), key);
  }
  const reorderableKeys = new Set<string>();
  for (const key of input.draggableThreadKeys) {
    const thread = input.threadByKey.get(key);
    if (thread && input.operableEnvironments.has(thread.environmentId)) {
      reorderableKeys.add(key);
    }
  }
  return { pinnedKeysById, activeKeysById, reorderableKeys };
}

const NO_DRAGGED_ORDER: readonly string[] = [];
const NO_DRAGGED_ORDERS: {
  readonly settledOrder: readonly string[];
  readonly activeOrder: readonly string[] | undefined;
} = { settledOrder: NO_DRAGGED_ORDER, activeOrder: undefined };

export function resolveDraggedOrders(input: {
  readonly drag: { readonly activeKey: string; readonly occurredAt: string };
  readonly threadByKey: ReadonlyMap<string, EnvironmentThreadShell>;
  readonly settledThreads: readonly EnvironmentThreadShell[];
  readonly activeThreads: readonly EnvironmentThreadShell[];
  readonly workingShelfEnabled: boolean;
}): typeof NO_DRAGGED_ORDERS {
  const { drag, threadByKey, settledThreads, activeThreads, workingShelfEnabled } = input;
  const thread = threadByKey.get(drag.activeKey);
  if (thread === undefined) return NO_DRAGGED_ORDERS;
  const others = (list: readonly EnvironmentThreadShell[]) =>
    list.filter((candidate) => threadShellKey(candidate) !== drag.activeKey);
  return {
    settledOrder: sortSettledThreads([
      ...others(settledThreads),
      applySidebarThreadDrop(thread, "settled", drag.occurredAt),
    ]).map(threadShellKey),
    activeOrder: workingShelfEnabled
      ? sortInboxThreadsByReturn(
          [...others(activeThreads), applySidebarThreadDrop(thread, "active", drag.occurredAt)],
          inboxReturns.returnedAt,
        ).map(threadShellKey)
      : undefined,
  };
}

function routeThreadOnly(
  threads: readonly EnvironmentThreadShell[],
  routeThreadKey: string | null,
): readonly EnvironmentThreadShell[] {
  if (routeThreadKey === null) return EMPTY_THREADS;
  const routeThread = threads.find((thread) => threadShellKey(thread) === routeThreadKey);
  return routeThread === undefined ? EMPTY_THREADS : [routeThread];
}

export function useSidebarThreads(input: {
  readonly grouping: EnvironmentGrouping<EnvironmentThreadShell>;
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly stickyWorkingShelf: boolean;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly serverConfigs: ReadonlySet<EnvironmentId>;
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
  readonly optimisticDrop: SidebarOptimisticDrop | null;
  readonly renamingRow: SidebarRenamingRow | null;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly routeRowThreadKey: string | null;
  readonly departingThreadKey: string | null;
  readonly folderGroups: readonly SidebarProjectSnapshot[] | null;
  readonly keepEmptyFolders: (group: SidebarProjectSnapshot) => boolean;
  readonly searching: boolean;
  readonly showThreadList: boolean;
}) {
  const { grouping, scopedProjectKeys, routeRowThreadKey, folderGroups, keepEmptyFolders } = input;
  const grouped = grouping.kind === "grouped";
  const workingShelfEnabled =
    useClientSettings((s) => s.sidebarWorkingShelfEnabled) && folderGroups === null;
  const showStickyWorkingShelf =
    !grouped && input.stickyWorkingShelf && workingShelfEnabled && input.showThreadList;
  const inboxReturnsVersion = useSyncExternalStore(
    inboxReturns.subscribe,
    inboxReturns.getSnapshot,
  );
  const snoozeWakeClock = useSnoozeWakeClock(input.threads);
  const partition = partitionSidebarThreads({
    ...input,
    // Keep the full sort order in a grouped environment for drag writes across hidden rows.
    scopedProjectKeys: grouped ? null : scopedProjectKeys,
    workingShelfEnabled,
    sortActiveBySend: folderGroups !== null,
    clockKey: `${snoozeWakeClock}:${inboxReturnsVersion}`,
  });
  const [mixedSettledExpanded, setMixedSettledExpanded] = useLocalStorage(
    SETTLED_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [mixedSnoozedExpanded, setMixedSnoozedExpanded] = useLocalStorage(
    SNOOZED_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [mixedWorkingExpanded, setMixedWorkingExpanded] = useLocalStorage(
    WORKING_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [expandedShelves, setExpandedShelves] = useLocalStorage(
    "t3code:sidebar:environment-shelves",
    [],
    expandedShelfKeys,
  );
  const [collapsedActiveScopes, setCollapsedActiveScopes] = useLocalStorage(
    "t3code:sidebar:active-collapsed-scopes",
    [],
    activeShelfScopes,
  );
  const shelfToggle = (id: EnvironmentId | null, shelf: "working" | "snoozed" | "settled") => {
    if (id === null && input.selectedEnvironmentId === null) {
      const [expanded, setExpanded] =
        shelf === "working"
          ? [mixedWorkingExpanded, setMixedWorkingExpanded]
          : shelf === "snoozed"
            ? [mixedSnoozedExpanded, setMixedSnoozedExpanded]
            : [mixedSettledExpanded, setMixedSettledExpanded];
      return { expanded, onToggle: () => setExpanded((value) => !value) };
    }
    const key = JSON.stringify([id ?? input.selectedEnvironmentId, shelf]);
    return {
      expanded: expandedShelves.includes(key),
      onToggle: () =>
        setExpandedShelves((current) =>
          current.includes(key) ? current.filter((value) => value !== key) : [...current, key],
        ),
    };
  };

  const projectExpandedById = useUiStateStore((store) => store.projectExpandedById);
  const setProjectExpanded = useUiStateStore((store) => store.setProjectExpanded);
  const [showAllFolderKeys, setShowAllFolderKeys] = useState<ReadonlySet<string>>(() => new Set());
  const toggleProjectFolder = (group: SidebarProjectSnapshot) => {
    const keys = sidebarFolderExpansionKeys(group);
    setProjectExpanded(
      group.projectKey.startsWith(ENVIRONMENT_PROJECT_SCOPE_PREFIX) ? group.projectKey : keys,
      !resolveProjectExpanded(projectExpandedById, keys),
    );
  };
  const toggleProjectFolderShowAll = (projectKey: string) =>
    setShowAllFolderKeys((current) => {
      const next = new Set(current);
      if (!next.delete(projectKey)) next.add(projectKey);
      return next;
    });

  const scopes = resolveOlderSettledScopes({
    environmentIds: [...input.serverConfigs.keys()].filter(
      (id) => input.selectedEnvironmentId === null || id === input.selectedEnvironmentId,
    ),
    scopedProjectKeys,
  });
  const [settledTailByScope, setSettledTailByScope] = useState<ReadonlyMap<string, number>>(
    new Map(),
  );
  const sectionInputs = (
    grouped ? grouping.sections : [{ environment: null, collapsed: false }]
  ).map(({ environment, collapsed }) => {
    const id = environment?.environmentId ?? null;
    const activeScope = id ?? input.selectedEnvironmentId;
    const settled = shelfToggle(id, "settled");
    const scoped = id === null ? scopes : scopes.filter((scope) => scope.environmentId === id);
    const tailKey = JSON.stringify([
      id,
      input.selectedEnvironmentId,
      [...(scopedProjectKeys ?? [])].sort(),
    ]);
    return {
      id,
      environment,
      collapsed,
      active: {
        expanded: !collapsedActiveScopes.includes(activeScope),
        onToggle: () =>
          setCollapsedActiveScopes((current) =>
            current.includes(activeScope)
              ? current.filter((value) => value !== activeScope)
              : [...current, activeScope],
          ),
      },
      settled,
      snoozed: shelfToggle(id, "snoozed"),
      working: shelfToggle(id, "working"),
      scopes: scoped,
      visibleCount: settledTailByScope.get(tailKey) ?? THREAD_LIST_SETTLED_INITIAL_COUNT,
      showMoreSettled: () =>
        setSettledTailByScope((current) =>
          new Map(current).set(
            tailKey,
            (current.get(tailKey) ?? THREAD_LIST_SETTLED_INITIAL_COUNT) +
              THREAD_LIST_SETTLED_PAGE_COUNT,
          ),
        ),
    };
  });
  const olderShelves = useOlderSettledShelves(
    sectionInputs.map((section) => ({
      ...section,
      expanded: !section.collapsed && (input.searching || section.settled.expanded),
      canFetch: !input.searching && !section.collapsed && section.settled.expanded,
    })),
  );
  const listedCounts = new Map<EnvironmentId | null, number>();
  const sectionByThreadKey = new Map<string, SidebarSection>();
  const searchableThreads: EnvironmentThreadShell[] = [];
  const sections = sectionInputs.map((section) => {
    const { id, collapsed } = section;
    const belongsToSection = (thread: EnvironmentThreadShell) =>
      id === null || thread.environmentId === id;
    const matchesProject = (thread: EnvironmentThreadShell) =>
      !grouped ||
      scopedProjectKeys === null ||
      scopedProjectKeys.has(`${thread.environmentId}:${thread.projectId}`);
    const match = (threads: readonly EnvironmentThreadShell[]) =>
      threads.filter((thread) => belongsToSection(thread) && matchesProject(thread));
    const pinnedThreads = match(partition.pinnedThreads);
    const activeThreads = match(partition.activeThreads);
    const workingThreads = match(partition.workingThreads);
    const snoozedThreads = match(partition.snoozedThreads);
    const settledThreads = match(partition.settledThreads);
    for (const [threads, section] of [
      [pinnedThreads, "pinned"],
      [activeThreads, "active"],
      [workingThreads, "working"],
      [snoozedThreads, "snoozed"],
      [settledThreads, "settled"],
    ] as const) {
      for (const thread of threads) sectionByThreadKey.set(threadShellKey(thread), section);
      searchableThreads.push(...threads);
    }
    const olderSettledShelf = olderShelves.byId.get(id)!;
    const shelves = deriveThreadListShelves({
      workingThreads,
      snoozedThreads,
      settledThreads,
      workingShelfExpanded: section.working.expanded,
      snoozedShelfExpanded: section.snoozed.expanded,
      settledShelfExpanded: section.settled.expanded,
      workingRouteThreadKey: routeRowThreadKey,
      parkedRouteThreadKey:
        routeRowThreadKey === input.departingThreadKey ? null : routeRowThreadKey,
      settledLimit: section.visibleCount,
      isListedSettled: olderSettledShelf.isListed,
      unloadedSettledCount: olderSettledShelf.unloadedCount(match(partition.visibleThreads)),
    });
    listedCounts.set(id, shelves.listedSettledThreads.length);
    const activeExpanded = section.active.expanded;
    const visibleActiveThreads = activeExpanded
      ? activeThreads
      : activeThreadsWhenCollapsed(activeThreads, routeRowThreadKey);
    const projectFolders =
      folderGroups === null || (!activeExpanded && activeThreads.length > 0)
        ? null
        : groupSidebarThreadsByProject(
            id === null ? folderGroups : folderGroups.filter((group) => group.environmentId === id),
            activeThreads,
            keepEmptyFolders,
          ).map((folder) => {
            const collapsed = !resolveProjectExpanded(
              projectExpandedById,
              sidebarFolderExpansionKeys(folder.group),
            );
            const showAll = !collapsed && showAllFolderKeys.has(folder.group.projectKey);
            const previewCount = collapsed ? 0 : PROJECT_FOLDER_PREVIEW_COUNT;
            const tail = folder.threads.slice(previewCount);
            const hidden = tail.filter((thread) => threadShellKey(thread) !== routeRowThreadKey);
            const listsAll = showAll || hidden.length === 0;
            return {
              group: folder.group,
              collapsed,
              threads: listsAll
                ? folder.threads
                : [
                    ...folder.threads.slice(0, previewCount),
                    ...routeThreadOnly(tail, routeRowThreadKey),
                  ],
              hiddenThreads: listsAll ? EMPTY_THREADS : hidden,
              canShowLess: showAll && hidden.length > 0,
            };
          });
    const display = {
      ...section,
      ...shelves,
      olderSettledShelf,
      // A failed page only blocks Show more while the shelf lists fewer rows than it shows.
      olderSettledFailed:
        olderSettledShelf.failed &&
        shelves.listedSettledThreads.length < olderSettledShelf.visibleCount,
      pinnedThreads,
      activeThreads,
      visibleActiveThreads,
      workingThreads,
      snoozedThreads,
      settledThreads,
      projectFolders,
      visibleWorkingThreads:
        showStickyWorkingShelf && !section.working.expanded
          ? EMPTY_THREADS
          : shelves.visibleWorkingThreads,
      count:
        pinnedThreads.length + activeThreads.length + workingThreads.length + snoozedThreads.length,
      fullPinnedOrder: partition.pinnedThreads.filter(belongsToSection).map(threadShellKey),
      fullActiveOrder: partition.activeThreads.filter(belongsToSection).map(threadShellKey),
    };
    return {
      ...display,
      items: collapsed ? [] : listItems(display, showStickyWorkingShelf),
    };
  });
  useOlderSettledShelfGrowth(olderShelves, listedCounts, !input.searching);

  const dragThreadByKey = new Map(
    partition.visibleThreads.map((thread) => [threadShellKey(thread), thread]),
  );
  return {
    ...partition,
    sections,
    workingShelfEnabled,
    showStickyWorkingShelf,
    toggleProjectFolder,
    toggleProjectFolderShowAll,
    searchableThreads,
    dragThreadByKey,
    settledThreadKeys: new Set(partition.settledThreads.map(threadShellKey)),
    snoozedThreadKeys: new Set(partition.snoozedThreads.map(threadShellKey)),
    sectionByThreadKey,
  };
}

function listItems(
  section: {
    id: EnvironmentId | null;
    count: number;
    settledCount: number;
    pinnedThreads: readonly EnvironmentThreadShell[];
    activeThreads: readonly EnvironmentThreadShell[];
    visibleActiveThreads: readonly EnvironmentThreadShell[];
    workingThreads: readonly EnvironmentThreadShell[];
    snoozedThreads: readonly EnvironmentThreadShell[];
    visibleWorkingThreads: readonly EnvironmentThreadShell[];
    visibleSnoozedThreads: readonly EnvironmentThreadShell[];
    renderedSettledThreads: readonly EnvironmentThreadShell[];
    projectFolders: readonly { threads: readonly EnvironmentThreadShell[] }[] | null;
  },
  sticky: boolean,
): SidebarListItem[] {
  const marker = (name: Extract<SidebarListItem, { kind: "marker" }>["marker"]): SidebarListItem =>
    section.id === null
      ? { kind: "marker", marker: name }
      : { kind: "marker", marker: name, environmentId: section.id };
  const rows = (
    threads: readonly EnvironmentThreadShell[],
    section: SidebarSection,
  ): SidebarListItem[] =>
    threads.map((thread) => ({ kind: "thread", key: threadShellKey(thread), section }));
  if ((section.projectFolders?.length ?? 0) === 0 && section.count + section.settledCount === 0) {
    return sticky ? [marker("working-header")] : [];
  }
  const working = [marker("working-header"), ...rows(section.visibleWorkingThreads, "working")];
  return [
    marker("pinned-header"),
    ...rows(section.pinnedThreads, "pinned"),
    marker("pinned-divider"),
    ...(section.activeThreads.length > 0 ? [marker("active-header")] : []),
    marker("active-placeholder"),
    ...rows(
      section.projectFolders?.flatMap((folder) => folder.threads) ?? section.visibleActiveThreads,
      "active",
    ),
    ...(!sticky && section.workingThreads.length > 0 ? working : []),
    ...(section.snoozedThreads.length > 0
      ? [marker("snoozed-header"), ...rows(section.visibleSnoozedThreads, "snoozed")]
      : []),
    marker("settled-header"),
    marker("settled-placeholder"),
    ...rows(section.renderedSettledThreads, "settled"),
    ...(sticky ? working : []),
  ];
}

function partitionSidebarThreads(input: SidebarThreadPartitionInput) {
  const {
    threads,
    scopedProjectKeys,
    delegatedUnderParent,
    serverConfigs,
    optimisticDrop,
    workingShelfEnabled,
    sortActiveBySend,
  } = input;
  const preciseNow = new Date().toISOString();
  const inboxObservation = inboxReturns.observe(workingShelfEnabled ? threads : null);
  // Availability gates dragging only; sorting stays consistent across clients.
  const partition = partitionThreadList({
    threads,
    now: preciseNow,
    scopedProjectKeys,
    delegatedUnderParent,
    workingShelfEnabled,
    sortActiveBySend,
    isWorking: inboxObservation.isWorking,
    inboxReturnAt: inboxObservation.returnedAt,
    sortSettled,
    heldRow: input.renamingRow,
    overrideThread:
      optimisticDrop === null
        ? undefined
        : (thread, threadKey) => {
            if (optimisticDrop.key !== threadKey) {
              // A drop can pin a member of the thread's group. Hold it in Pinned until that lands.
              const orderKey = optimisticDrop.assignedKeys.get(threadKey);
              return optimisticDrop.section === "pinned" &&
                orderKey !== undefined &&
                thread.pinnedAt == null
                ? {
                    section: "pinned",
                    thread: {
                      ...thread,
                      pinnedAt: optimisticDrop.occurredAt,
                      pinOrderKey: orderKey,
                    },
                  }
                : null;
            }
            const projected = applySidebarThreadDrop(
              thread,
              optimisticDrop.section,
              optimisticDrop.occurredAt,
              optimisticDrop.assignedKeys.get(threadKey),
            );
            const grouped = optimisticDrop.group
              ? { ...projected, group: optimisticDrop.group.to }
              : projected;
            const section: SidebarSection =
              optimisticDrop.section === "pinned"
                ? "pinned"
                : optimisticDrop.section === "settled"
                  ? "settled"
                  : workingShelfEnabled && !grouped.group && isThreadWorking(projected)
                    ? "working"
                    : "active";
            return {
              section,
              thread: optimisticDrop.clearsSnooze
                ? grouped
                : { ...grouped, snoozedAt: thread.snoozedAt, snoozedUntil: thread.snoozedUntil },
            };
          },
  });
  const draggableThreadKeys = resolveSidebarReorderableThreadKeys({
    threads: partition.visibleThreads,
    serverConfigs,
    connectedEnvironmentIds: input.connectedEnvironmentIds,
  });
  return {
    pinnedThreads:
      optimisticDrop?.section !== "pinned" || optimisticDrop.order === null
        ? partition.pinnedThreads
        : orderItemsByPreferredIds({
            items: partition.pinnedThreads,
            preferredIds: optimisticDrop.order,
            getId: threadShellKey,
          }),
    draggableThreadKeys,
    activeThreads:
      optimisticDrop?.section !== "active" || optimisticDrop.order === null
        ? partition.activeThreads
        : orderItemsByPreferredIds({
            items: partition.activeThreads,
            preferredIds: optimisticDrop.order,
            getId: threadShellKey,
          }),
    workingThreads: partition.workingThreads,
    snoozedThreads: partition.snoozedThreads,
    settledThreads: partition.settledThreads,
    visibleThreads: partition.visibleThreads,
    inboxReturnAt: inboxObservation.returnedAt,
    snoozeNow: preciseNow,
  };
}

const EMPTY_DRAFT_IDS: readonly DraftId[] = [];

export function visibleSidebarRows(
  sections: ReturnType<typeof useSidebarThreads>["sections"],
  outlines: ReturnType<typeof useSidebarOutlines>["outlines"],
  routeRowThreadKey: string | null,
  draftIds: readonly DraftId[],
  draftSessions: Readonly<Record<string, DraftThreadState>>,
  showThreadList: boolean,
  searchKeys: readonly string[] | null,
) {
  const visibleSections = sections.map((section) => ({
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
      !showThreadList || section.collapsed
        ? EMPTY_DRAFT_IDS
        : draftIds.filter(
            (id) => section.id === null || draftSessions[id]?.environmentId === section.id,
          ),
  }));
  const listedDraftIds = visibleSections.flatMap((section) => section.draftIds);
  const draftIdByRowKey = new Map<string, DraftId>(listedDraftIds.map((id) => [`draft:${id}`, id]));

  const orderedRowKeys =
    searchKeys ??
    visibleSections.flatMap((section) => [
      ...section.draftIds.map((id) => `draft:${id}`),
      ...section.items.flatMap((item) =>
        item.kind === "thread" && !item.hidden ? [item.key] : [],
      ),
    ]);
  const orderedThreadKeys = orderedRowKeys.filter((key) => !draftIdByRowKey.has(key));
  return { visibleSections, listedDraftIds, draftIdByRowKey, orderedRowKeys, orderedThreadKeys };
}
