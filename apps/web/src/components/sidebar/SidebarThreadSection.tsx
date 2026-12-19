import { Fragment, useState, type ReactNode } from "react";
import { SortableContext } from "@dnd-kit/sortable";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentId } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { THREAD_LIST_SETTLED_PAGE_COUNT } from "@t3tools/client-runtime/state/thread-list";
import { part, plural, useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { cn } from "~/lib/utils";
import { sidebarListItemId, type SidebarListItem, type SidebarSection } from "../Sidebar.logic";
import { SidebarEnvironmentHeader, sidebarEnvironmentRowId } from "./SidebarEnvironmentControls";
import {
  SidebarDragBoundary,
  SidebarSectionHeader,
  SidebarSectionPlaceholder,
  sidebarShelfRowId,
} from "./SidebarListMarkers";
import { SidebarProjectFolderHeader, sidebarFolderRowId } from "./SidebarProjectFolderHeader";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { createSidebarSortingStrategy } from "../Sidebar.drag";
import { resolveDraggedOrders } from "./useSidebarThreads";
import type { useSidebarRows } from "./useSidebarRows";
import { SidebarDraftBlock } from "./SidebarDraftBlock";

// Rows call the strategy only while dragging, so between drags one fixed strategy keeps them still.
const IDLE_SORTING_STRATEGY = () => null;

const REVEAL_ROW_CLASS_NAME =
  "flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-start text-sm text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground aria-disabled:cursor-default";

export function sidebarNavigationParent(section: SidebarSection, environmentId?: EnvironmentId) {
  if (section !== "pinned") return sidebarShelfRowId(section, environmentId);
  return environmentId === undefined ? undefined : sidebarEnvironmentRowId(environmentId);
}

export function SidebarThreadSection({
  section,
  drafts,
  onFileDropDraft,
  showStickyWorkingShelf,
  drag,
  dragging,
  workingShelfEnabled,
  routeThreadKey,
  renderGroupRow,
  threadByKey,
  renderThreadRow,
  toggleEnvironment,
  toggleProjectFolder,
  toggleProjectFolderShowAll,
  startThreadInProjectFolder,
  handleProjectFolderContextMenu,
  onDragProject,
  draggedProject,
  onDropProject,
}: {
  section: ReturnType<typeof useSidebarRows>["visibleSections"][number];
  drafts: Omit<
    Parameters<typeof SidebarDraftBlock>[0],
    "draftIds" | "navigationParent" | "onFileDropDraft"
  >;
  onFileDropDraft: Parameters<typeof SidebarDraftBlock>[0]["onFileDropDraft"];
  showStickyWorkingShelf: boolean;
  drag: {
    activeKey: string;
    occurredAt: string;
    activeSection: SidebarSection;
    targetSection: SidebarSection | null;
    group: boolean;
    sectionId: EnvironmentId | null;
  } | null;
  dragging: boolean;
  workingShelfEnabled: boolean;
  routeThreadKey: string | null;
  renderGroupRow: (
    item: Extract<SidebarListItem, { kind: "group" }>,
    environmentId?: EnvironmentId,
  ) => ReactNode;
  threadByKey: ReadonlyMap<string, EnvironmentThreadShell>;
  renderThreadRow: (
    thread: EnvironmentThreadShell,
    section: SidebarSection,
    folderRow?: string,
    environmentId?: EnvironmentId,
  ) => ReactNode;
  toggleEnvironment: (environmentId: EnvironmentId) => void;
  toggleProjectFolder: (group: SidebarProjectSnapshot) => void;
  toggleProjectFolderShowAll: (projectKey: string) => void;
  startThreadInProjectFolder: Parameters<typeof SidebarProjectFolderHeader>[0]["onNewThread"];
  handleProjectFolderContextMenu: Parameters<typeof SidebarProjectFolderHeader>[0]["onContextMenu"];
  onDragProject: Parameters<typeof SidebarProjectFolderHeader>[0]["onDragProject"];
  draggedProject: Parameters<typeof SidebarProjectFolderHeader>[0]["draggedProject"];
  onDropProject: Parameters<typeof SidebarProjectFolderHeader>[0]["onDropProject"];
}) {
  const gt = useGT();
  const nextSortableIds = section.items.map(sidebarListItemId);
  const [sortableIds, setSortableIds] = useState(nextSortableIds);
  // SortableContext invalidates every row when the items array changes identity.
  if (!arrayElementsEqual(sortableIds, nextSortableIds)) {
    setSortableIds(nextSortableIds);
  }
  const {
    projectFolders,
    activeThreads,
    active,
    workingThreads,
    snoozedThreads,
    settledCount,
    renderedSettledThreads,
    settled,
    snoozed,
    working,
    hiddenSettledCount,
    olderSettledShelf,
    olderSettledFailed,
    showMoreSettled,
    environment,
  } = section;
  const environmentId = environment?.environmentId;
  const localDrag = drag?.sectionId === section.id ? drag : null;
  const from = localDrag && !localDrag.group ? localDrag.activeSection : null;
  const targetSection = from === null ? null : (localDrag?.targetSection ?? null);
  const sortDrag =
    localDrag === null
      ? null
      : resolveDraggedOrders({
          drag: localDrag,
          threadByKey,
          settledThreads: section.settledThreads,
          activeThreads,
          workingShelfEnabled,
        });
  const sortingStrategy = dragging
    ? createSidebarSortingStrategy({
        items: section.items,
        enabled: sortDrag !== null,
        ...(environmentId === undefined ? {} : { environmentId }),
        settledOrder: sortDrag?.settledOrder ?? [],
        ...(sortDrag?.activeOrder === undefined ? {} : { activeOrder: sortDrag.activeOrder }),
        settledExpanded: settled.expanded,
        settledVisibleCount: section.visibleCount,
        routeThreadKey,
        snoozedThreadCount: snoozedThreads.length,
      })
    : IDLE_SORTING_STRATEGY;
  const navigationParent =
    environmentId === undefined ? undefined : sidebarEnvironmentRowId(environmentId);
  const header =
    environment === null ? null : (
      <SidebarEnvironmentHeader
        environment={environment}
        collapsed={section.collapsed}
        count={section.count}
        onToggle={() => toggleEnvironment(environment.environmentId)}
      />
    );
  if (section.collapsed) return <Fragment key={section.id}>{header}</Fragment>;
  const items: ReactNode[] = [
    <SidebarDraftBlock
      key="draft-sessions"
      {...drafts}
      onFileDropDraft={onFileDropDraft}
      draftIds={section.draftIds}
      navigationParent={navigationParent}
    />,
  ];
  const workingItems: ReactNode[] = [];
  for (const item of section.items) {
    if (item.kind === "group") {
      (showStickyWorkingShelf && item.section === "working" ? workingItems : items).push(
        renderGroupRow(item, environmentId),
      );
      continue;
    }
    if (item.kind === "thread") {
      if (item.hidden) continue;
      // Folders draw active rows in their own place below.
      if (projectFolders !== null && item.section === "active") continue;
      const target = showStickyWorkingShelf && item.section === "working" ? workingItems : items;
      target.push(
        renderThreadRow(threadByKey.get(item.key)!, item.section, undefined, environmentId),
      );
      continue;
    }
    if (projectFolders !== null && item.marker === "active-placeholder") {
      for (const folder of projectFolders) {
        const folderRow = sidebarFolderRowId(folder.group.projectKey);
        const showMore = !folder.collapsed && folder.hiddenThreads.length > 0;
        items.push(
          <SidebarProjectFolderHeader
            key={`project-folder:${folder.group.projectKey}`}
            group={folder.group}
            navigationParent={
              activeThreads.length > 0
                ? sidebarShelfRowId("active", environmentId)
                : navigationParent
            }
            collapsed={folder.collapsed}
            hiddenThreads={folder.hiddenThreads}
            onDragProject={onDragProject}
            draggedProject={draggedProject}
            onDropProject={onDropProject}
            onToggle={toggleProjectFolder}
            onNewThread={startThreadInProjectFolder}
            onContextMenu={handleProjectFolderContextMenu}
          />,
        );
        for (const thread of folder.threads) {
          items.push(renderThreadRow(thread, "active", folderRow, environmentId));
        }
        if (showMore || folder.canShowLess) {
          items.push(
            <li key={`project-folder-more:${folder.group.projectKey}`} className="list-none">
              <button
                type="button"
                data-sidebar-row={`${folderRow}:more`}
                data-sidebar-parent={folderRow}
                onClick={() => toggleProjectFolderShowAll(folder.group.projectKey)}
                className={REVEAL_ROW_CLASS_NAME}
              >
                <ChevronDownIcon
                  aria-hidden
                  className={cn("size-4 shrink-0", !showMore && "rotate-180")}
                />
                {showMore
                  ? gt`${plural(
                      { count: folder.hiddenThreads.length },
                      {
                        one: part`Show ${{ count: folder.hiddenThreads.length }} more`,
                        other: part`Show ${{ count: folder.hiddenThreads.length }} more`,
                      },
                    )}`
                  : gt`Show less`}
              </button>
            </li>,
          );
        }
      }
      continue;
    }
    switch (item.marker) {
      case "pinned-header":
        items.push(
          <SidebarDragBoundary
            key="pinned-header"
            environmentId={environmentId}
            marker="pinned-header"
            label={gt({ context: "sidebar section" })`Pinned`}
            visible={from !== null}
            isDropTarget={targetSection === "pinned"}
          />,
        );
        break;
      case "pinned-divider":
        items.push(
          <SidebarDragBoundary
            key="pinned-divider"
            environmentId={environmentId}
            marker="pinned-divider"
            label={gt({ context: "sidebar section" })`Active`}
            visible={from !== null}
            isDropTarget={targetSection === "active"}
          />,
        );
        break;
      case "active-header":
        items.push(
          <SidebarSectionHeader
            key="active-shelf-header"
            environmentId={environmentId}
            marker="active-header"
            navigationParent={navigationParent}
            label={gt({ context: "sidebar section" })`Active`}
            count={activeThreads.length}
            toggle={active}
          />,
        );
        break;
      case "active-placeholder":
        items.push(
          <SidebarSectionPlaceholder
            key="active-placeholder"
            environmentId={environmentId}
            marker="active-placeholder"
            label={gt({ context: "sidebar section" })`Active`}
            showHint={
              from !== null &&
              (activeThreads.length === 0 ||
                (from === "active" &&
                  activeThreads.length === 1 &&
                  targetSection !== null &&
                  targetSection !== "active"))
            }
            isDropTarget={targetSection === "active"}
          />,
        );
        break;
      case "working-header":
        (showStickyWorkingShelf ? workingItems : items).push(
          <SidebarSectionHeader
            key="working-shelf-header"
            environmentId={environmentId}
            marker="working-header"
            navigationParent={navigationParent}
            className={
              showStickyWorkingShelf
                ? "sticky top-0 z-10 bg-sidebar"
                : environment === null
                  ? "mt-auto"
                  : undefined
            }
            label={gt({ context: "sidebar section" })`Working`}
            count={workingThreads.length}
            toggle={working}
          />,
        );
        break;
      case "snoozed-header":
        items.push(
          <SidebarSectionHeader
            key="snoozed-shelf-header"
            environmentId={environmentId}
            marker="snoozed-header"
            navigationParent={navigationParent}
            className={cn(environment === null && workingThreads.length === 0 && "mt-auto")}
            label={gt({ context: "sidebar section" })`Snoozed`}
            count={snoozedThreads.length}
            toggle={snoozed}
          />,
        );
        break;
      case "settled-header":
        items.push(
          <SidebarSectionHeader
            key="settled-shelf-header"
            environmentId={environmentId}
            marker="settled-header"
            navigationParent={navigationParent}
            className={cn(
              environment === null &&
                workingThreads.length + snoozedThreads.length === 0 &&
                "mt-auto",
            )}
            label={gt({ context: "sidebar section" })`Settled`}
            count={settledCount}
            dragging={from !== null}
            isDropTarget={targetSection === "settled"}
            toggle={settled}
          />,
        );
        break;
      case "settled-placeholder":
        items.push(
          <SidebarSectionPlaceholder
            key="settled-placeholder"
            environmentId={environmentId}
            marker="settled-placeholder"
            label={gt({ context: "sidebar section" })`Settled`}
            showHint={
              from !== null &&
              (renderedSettledThreads.length === 0 ||
                (from === "settled" &&
                  renderedSettledThreads.length === 1 &&
                  targetSection !== null &&
                  targetSection !== "settled"))
            }
            isDropTarget={targetSection === "settled"}
          />,
        );
        break;
    }
  }
  if (showStickyWorkingShelf && workingItems.length > 0) {
    items.push(
      <li
        key="sticky-working-shelf"
        data-testid="sticky-working-shelf"
        className="sticky bottom-0 z-20 mt-auto list-none border-t border-sidebar-border bg-sidebar pb-2"
      >
        <ul
          role="presentation"
          className="flex max-h-[min(50dvh,24rem)] flex-col gap-px overflow-y-auto overscroll-y-contain [scrollbar-width:thin]"
        >
          {workingItems}
        </ul>
      </li>,
    );
  }
  if (settled.expanded && hiddenSettledCount > 0) {
    items.push(
      <li key="settled-more" className="list-none">
        <button
          type="button"
          data-sidebar-row={
            environmentId === undefined
              ? "settled:more"
              : `${sidebarShelfRowId("settled", environmentId)}:more`
          }
          data-sidebar-parent={sidebarShelfRowId("settled", environmentId)}
          aria-disabled={olderSettledShelf.loading}
          onClick={() => {
            if (olderSettledShelf.loading) return;
            olderSettledShelf.retry();
            // A failed page was already counted when it was first asked for.
            if (!olderSettledFailed) showMoreSettled();
          }}
          className={REVEAL_ROW_CLASS_NAME}
        >
          {/* Plus means "add", so revealing more uses a chevron. */}
          <ChevronDownIcon aria-hidden className="size-4 shrink-0" />
          {olderSettledShelf.loading
            ? gt`Loading`
            : olderSettledFailed
              ? gt`Could not load older threads. Retry`
              : gt`${plural(
                  {
                    count: Math.min(hiddenSettledCount, THREAD_LIST_SETTLED_PAGE_COUNT),
                  },
                  {
                    one: part`Show ${{ count: Math.min(hiddenSettledCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more`,
                    other: part`Show ${{ count: Math.min(hiddenSettledCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more`,
                  },
                )}`}
        </button>
      </li>,
    );
  }
  return (
    <Fragment key={section.id ?? "mixed"}>
      {header}
      <SortableContext items={sortableIds} strategy={sortingStrategy}>
        {items}
      </SortableContext>
    </Fragment>
  );
}
