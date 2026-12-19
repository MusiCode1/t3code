import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  planSidebarThreadDrop,
  resolveSidebarDropTarget,
  SidebarListItem,
} from "../Sidebar.logic";

// A project filter hides rows from the drop slots, but their persisted order remains meaningful.
export function insertSidebarDropIntoFullOrder(
  fullOrder: readonly string[],
  visibleOrder: readonly string[],
  movedKey: string,
): readonly string[] {
  const movedIndex = visibleOrder.indexOf(movedKey);
  if (movedIndex === -1) return fullOrder;
  const visible = new Set(visibleOrder);
  const previousVisible = fullOrder.filter((key) => visible.has(key));
  if (
    previousVisible.length === visibleOrder.length &&
    previousVisible.every((key, index) => key === visibleOrder[index])
  )
    return fullOrder;
  const order = fullOrder.filter((key) => key !== movedKey);
  const next = visibleOrder[movedIndex + 1];
  const previous = visibleOrder[movedIndex - 1];
  const index =
    next === undefined
      ? previous === undefined
        ? order.length
        : order.indexOf(previous) + 1
      : order.indexOf(next);
  order.splice(index < 0 ? order.length : index, 0, movedKey);
  return order;
}

type Drop = Parameters<typeof planSidebarThreadDrop>[0];

export function canDropInEnvironment(input: Drop) {
  const { activeKey, target, pinnedOrder, activeOrder, environmentId } = input;
  if (!input.reorderableKeys.has(activeKey)) return false;
  return (
    environmentId === undefined ||
    [activeKey, ...target.pinnedOrder, ...target.activeOrder, ...pinnedOrder, ...activeOrder].every(
      (key) => parseScopedThreadKey(key)?.environmentId === environmentId,
    )
  );
}

export function timeOrderedActiveDrop(
  input: Drop,
): ReturnType<typeof planSidebarThreadDrop> | undefined {
  if (!input.activeTimeOrdered || input.target.group != null) return undefined;
  const {
    activeSection,
    activePinned = activeSection === "pinned",
    activeSettled = activeSection === "settled",
  } = input;
  return activeSection === "active"
    ? { kind: "none" }
    : {
        kind: "move-active",
        order: null,
        assignments: [],
        unpin: activePinned,
        unsettle: activeSettled,
        unsnooze: activeSection === "snoozed",
      };
}

export function projectedActiveOrder(
  target: NonNullable<ReturnType<typeof resolveSidebarDropTarget>>,
  active: SidebarListItem,
  group: readonly SidebarListItem[],
  activeOrder: readonly string[] | undefined,
) {
  return activeOrder !== undefined &&
    target.section === "active" &&
    active.kind === "thread" &&
    active.group === undefined &&
    target.group === null &&
    group.every((row) => row.kind !== "group")
    ? activeOrder
    : target.rows;
}
