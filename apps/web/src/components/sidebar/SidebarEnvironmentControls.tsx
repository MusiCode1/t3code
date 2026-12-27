import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useDroppable } from "@dnd-kit/core";
import type { EnvironmentGroupingEnvironment } from "@t3tools/client-runtime/state/environment-grouping";
import { useGT } from "gt-react";
import { ChevronDownIcon, ServerIcon } from "lucide-react";
import { Button } from "../ui/button";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";

export function sidebarEnvironmentRowId(environmentId: EnvironmentId) {
  return `environment:${environmentId}`;
}

export function SidebarEnvironmentHeader(props: {
  environment: EnvironmentGroupingEnvironment;
  collapsed: boolean;
  count: number;
  onToggle: () => void;
}) {
  const gt = useGT();
  const { environmentId, label, isConnected } = props.environment;
  const { setNodeRef } = useDroppable({ id: sidebarEnvironmentRowId(environmentId) });
  return (
    <li ref={setNodeRef} className="list-none" data-thread-selection-safe>
      <CollapsibleSectionHeader
        data-sidebar-row={sidebarEnvironmentRowId(environmentId)}
        data-testid="sidebar-environment-toggle"
        expanded={!props.collapsed}
        onClick={props.onToggle}
        accessory={<span className="font-normal tabular-nums">{props.count}</span>}
      >
        <span className="flex items-center gap-1.5">
          <bdi className="min-w-0 truncate">{label}</bdi>
          {!isConnected && (
            <span className="shrink-0 font-normal text-sidebar-muted-foreground">
              {gt`Not connected`}
            </span>
          )}
        </span>
      </CollapsibleSectionHeader>
    </li>
  );
}

export function SidebarEnvironmentSelector(props: {
  environments: readonly EnvironmentGroupingEnvironment[];
  selected: EnvironmentId | null;
  onSelect: (environmentId: EnvironmentId | null) => void;
}) {
  const gt = useGT();
  if (props.environments.length < 2 && props.selected === null) return null;
  const all = gt`All environments`;
  const selected = props.environments.find(({ environmentId }) => environmentId === props.selected);
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            variant="ghost-muted"
            size="sm"
            className="w-full justify-start"
            aria-label={gt`Filter by environment`}
          />
        }
      >
        <ServerIcon aria-hidden className="shrink-0" />
        <bdi className="min-w-0 truncate">{selected?.label ?? all}</bdi>
        <ChevronDownIcon aria-hidden className="ms-auto shrink-0" />
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuRadioGroup
          value={selected?.environmentId ?? ""}
          onValueChange={(value) =>
            props.onSelect(
              props.environments.find(({ environmentId }) => environmentId === value)
                ?.environmentId ?? null,
            )
          }
        >
          <MenuRadioItem value="" closeOnClick>
            {all}
          </MenuRadioItem>
          {props.environments.map(({ environmentId, label }) => (
            <MenuRadioItem key={environmentId} value={environmentId} closeOnClick>
              <bdi className="truncate">{label}</bdi>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}
