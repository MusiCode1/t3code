import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveSidebarDropTarget, sidebarMarkerId, type SidebarSection } from "../Sidebar.logic";
import { insertSidebarDropIntoFullOrder } from "./sidebarDropOrder";
import type { useSidebarRows } from "./useSidebarRows";

type Rows = ReturnType<typeof useSidebarRows>;
type Section = Rows["visibleSections"][number];

export function destinationOrder(
  sections: readonly Pick<Section, "id" | "fullActiveOrder" | "fullPinnedOrder">[],
  key: string,
) {
  const id = parseScopedThreadKey(key)?.environmentId;
  const section = sections.find((section) => section.id === null || section.id === id);
  return { pinnedKeys: section?.fullPinnedOrder ?? [], activeKeys: section?.fullActiveOrder ?? [] };
}

export function createSidebarDropScope(input: {
  visibleSections: Rows["visibleSections"];
  groupOutlines: Rows["groupOutlines"];
  dragThreadByKey: ReadonlyMap<string, EnvironmentThreadShell>;
  threadByKey: ReadonlyMap<string, EnvironmentThreadShell>;
  projectFoldersEnabled: boolean;
}) {
  const { visibleSections, groupOutlines, dragThreadByKey, threadByKey, projectFoldersEnabled } =
    input;
  const groupedByEnvironment = visibleSections[0]?.id != null;
  function pickup(activeKey: string, activeSection: SidebarSection) {
    const draggedGroup = groupOutlines.has(activeKey);
    const dragEnvironmentId = (
      groupOutlines.get(activeKey)?.members[0] ?? threadByKey.get(activeKey)
    )?.environmentId;
    const boundary = sidebarMarkerId(
      draggedGroup && activeSection === "active" ? "pinned-divider" : "pinned-header",
      groupedByEnvironment ? dragEnvironmentId : undefined,
    );
    const dragSection = visibleSections.find(
      (section) => section.id === null || section.id === dragEnvironmentId,
    );
    const activeThreads = dragSection?.activeThreads ?? [];
    const renderedSettledThreads = dragSection?.renderedSettledThreads ?? [];
    const hints =
      Number(
        activeThreads.length === 0 || (activeSection === "active" && activeThreads.length === 1),
      ) +
      Number(
        renderedSettledThreads.length === 0 ||
          (activeSection === "settled" && renderedSettledThreads.length === 1),
      );

    return { boundary, hints };
  }
  const dropSectionOf = (key: string) => {
    const source = groupOutlines.get(key)?.members[0] ?? dragThreadByKey.get(key);
    if (!source) return undefined;
    return visibleSections.find(
      (section) => section.id === (groupedByEnvironment ? source.environmentId : null),
    );
  };
  const targetFor = (activeKey: string, overId: string) => {
    const section = dropSectionOf(activeKey);
    if (section === undefined) return null;
    return resolveTarget(section, activeKey, overId);
  };
  function resolveTarget(section: Section, activeKey: string, overId: string) {
    const target = resolveSidebarDropTarget(section.items, activeKey, overId);
    return target?.section === "active" && !section.active.expanded ? null : target;
  }

  function destination(activeKey: string, overId: string) {
    const section = dropSectionOf(activeKey);
    if (!section || projectFoldersEnabled) return null;
    const { fullPinnedOrder: pinnedKeys, fullActiveOrder: activeKeys } = section;
    const visibleTarget = resolveTarget(section, activeKey, overId);
    if (visibleTarget === null) return null;
    const target =
      section.id === null || groupOutlines.has(activeKey)
        ? visibleTarget
        : {
            ...visibleTarget,
            pinnedOrder: insertSidebarDropIntoFullOrder(
              pinnedKeys,
              visibleTarget.pinnedOrder,
              activeKey,
            ),
            activeOrder: insertSidebarDropIntoFullOrder(
              activeKeys,
              visibleTarget.activeOrder,
              activeKey,
            ),
          };

    return {
      pinnedKeys,
      activeKeys,
      target,
      environment: section.id === null ? {} : { environmentId: section.id },
      targetGroup:
        target.group === null || groupOutlines.has(activeKey)
          ? null
          : [...groupOutlines.values()].find(
              (outline) =>
                outline.group.id === target.group &&
                (section.id === null || outline.members[0]?.environmentId === section.id),
            )?.group,
    };
  }
  return { pickup, dropSectionOf, targetFor, destination };
}
