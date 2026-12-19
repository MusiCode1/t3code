import type { EnvironmentId } from "@t3tools/contracts";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useLayoutEffect, type ReactNode } from "react";
import { cn } from "~/lib/utils";
import { useUiLanguage } from "../../i18n";
import {
  animateSidebarLayoutChanges,
  sidebarMarkerId,
  type SidebarListMarker,
} from "../Sidebar.logic";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SIDEBAR_SORTABLE_DRAG_DISABLED } from "./SidebarThreadRow";

function SortableSidebarMarker(props: {
  // fork(sidebar) sortable-marker-scope
  environmentId?: EnvironmentId | undefined;
  marker: SidebarListMarker;
  className?: string;
  children?: ReactNode;
  revealOverflow?: boolean;
  "data-testid"?: string;
}) {
  const { node, setNodeRef, transform, transition } = useSortable({
    // fork(sidebar) sortable-marker-id
    id: sidebarMarkerId(props.marker, props.environmentId),
    disabled: SIDEBAR_SORTABLE_DRAG_DISABLED,
    animateLayoutChanges: animateSidebarLayoutChanges,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the projected drop box inside the scroll viewport as drag transforms move it
  useLayoutEffect(() => {
    if (props.revealOverflow && transform?.y !== undefined) {
      node.current?.firstElementChild?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [node, props.revealOverflow, transform?.y]);
  return (
    <li
      ref={setNodeRef}
      data-thread-selection-safe
      data-testid={props["data-testid"]}
      // fork(sidebar) boundary-attribute
      data-sidebar-sortable-marker={sidebarMarkerId(props.marker, props.environmentId)}
      className={cn("list-none", props.className)}
      style={{
        transform: CSS.Translate.toString(transform),
        transition: props.marker.endsWith("-placeholder") ? "none" : transition,
        visibility: transform?.scaleY === 0 ? "hidden" : undefined,
      }}
    >
      {props.children}
    </li>
  );
}

export function SidebarSectionPlaceholder(props: {
  // fork(sidebar) placeholder-scope
  environmentId?: EnvironmentId | undefined;
  marker: "active-placeholder" | "settled-placeholder";
  label: string;
  showHint: boolean;
  isDropTarget: boolean;
}) {
  const { t: uiT } = useUiLanguage();

  return (
    <SortableSidebarMarker
      marker={props.marker}
      // fork(sidebar) placeholder-marker
      environmentId={props.environmentId}
      data-testid={`sidebar-${props.marker}`}
      className="relative mx-0.5 -mb-px h-0"
      // Revealing on every drag scrolls the list out from under the pointer.
      revealOverflow={
        props.marker === "settled-placeholder" && props.showHint && props.isDropTarget
      }
    >
      {props.showHint ? (
        <div
          className={cn(
            "absolute inset-x-0 top-0 flex h-9 items-center justify-center rounded-md border border-dashed border-sidebar-foreground/25 text-xs text-sidebar-foreground/80",
            props.isDropTarget && "border-primary/40 bg-primary/5 text-primary",
          )}
        >
          {uiT(props.label)}
        </div>
      ) : null}
    </SortableSidebarMarker>
  );
}

export function SidebarDragBoundary(props: {
  // fork(sidebar) boundary-scope
  environmentId?: EnvironmentId | undefined;
  marker: "pinned-header" | "pinned-divider";
  label: string;
  visible: boolean;
  isDropTarget: boolean;
}) {
  const { t: uiT } = useUiLanguage();

  return (
    <SortableSidebarMarker
      marker={props.marker}
      // fork(sidebar) boundary-marker
      environmentId={props.environmentId}
      data-testid={`sidebar-${props.marker}`}
      className={cn("pointer-events-none relative mx-0.5 -mb-px", props.visible ? "h-6" : "h-0")}
    >
      {props.visible ? (
        <div className="sidebar-drag-boundary-label absolute inset-x-2 top-1 flex h-4 items-center gap-2">
          <span
            className={cn(
              "shrink-0 text-xs font-medium",
              props.isDropTarget ? "text-primary" : "text-sidebar-foreground/80",
            )}
          >
            {uiT(props.label)}
          </span>
          <span
            aria-hidden
            className={cn(
              "h-px flex-1",
              props.isDropTarget ? "bg-primary/50" : "bg-sidebar-foreground/25",
            )}
          />
        </div>
      ) : null}
    </SortableSidebarMarker>
  );
}

// fork(sidebar) shelf-row-id
export function sidebarShelfRowId(
  shelf: "active" | "working" | "snoozed" | "settled",
  environmentId?: EnvironmentId,
) {
  return environmentId === undefined
    ? `shelf:${shelf}`
    : sidebarMarkerId(`${shelf}-header`, environmentId);
}

export function SidebarSectionHeader(props: {
  // fork(sidebar) shelf-scope
  environmentId?: EnvironmentId | undefined;
  navigationParent?: string | undefined;
  marker: "active-header" | "working-header" | "snoozed-header" | "settled-header";
  label: string;
  /** A muted trailing count. */
  count: number;
  className?: string | undefined;
  dragging?: boolean;
  isDropTarget?: boolean;
  toggle: { expanded: boolean; onToggle: () => void };
}) {
  const { t: uiT } = useUiLanguage();

  const shelf = {
    // fork(sidebar) active-shelf
    "active-header": "active",
    "working-header": "working",
    "snoozed-header": "snoozed",
    "settled-header": "settled",
  } as const;
  return (
    <SortableSidebarMarker
      marker={props.marker}
      // fork(sidebar) shelf-marker
      environmentId={props.environmentId}
      data-testid={`sidebar-${props.marker}`}
      className={cn("relative mx-0.5 h-8", props.className)}
    >
      <CollapsibleSectionHeader
        // fork(sidebar) shelf-navigation
        data-sidebar-row={sidebarShelfRowId(shelf[props.marker], props.environmentId)}
        data-sidebar-parent={props.navigationParent}
        onClick={props.toggle.onToggle}
        expanded={props.toggle.expanded}
        tone={props.isDropTarget ? "accent" : props.dragging ? "emphasized" : "muted"}
        data-testid={`sidebar-${shelf[props.marker]}-shelf-toggle`}
        accessory={<span className="font-normal tabular-nums">{props.count}</span>}
      >
        {uiT(props.label)}
      </CollapsibleSectionHeader>
    </SortableSidebarMarker>
  );
}
