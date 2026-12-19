import { Fragment, type ReactNode } from "react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { useSidebarEnvironments } from "./useSidebarEnvironments";
import type { EnvironmentId } from "@t3tools/contracts";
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

export function sidebarSearchResults(
  groupThreads: ReturnType<typeof useSidebarEnvironments>["groupThreads"],
  titles: readonly EnvironmentThreadShell[],
  messages: readonly EnvironmentThreadShell[],
) {
  const matches = [...titles, ...messages];
  const grouping = groupThreads(matches);
  const results =
    grouping.kind === "ungrouped"
      ? matches
      : grouping.sections.flatMap((section) => (section.collapsed ? [] : section.threads));
  return { grouping, results, showList: results.length > 0 || grouping.kind === "grouped" };
}

export function SidebarSearchSections(props: {
  search: ReturnType<typeof sidebarSearchResults>;
  sections: readonly { id: EnvironmentId | null; count: number }[];
  toggleEnvironment: (id: EnvironmentId) => void;
  renderResult: (thread: EnvironmentThreadShell, index: number) => ReactNode;
}) {
  const { grouping, results } = props.search;
  if (grouping.kind === "ungrouped") return results.map(props.renderResult);
  const indices = new Map(results.map((thread, index) => [thread, index]));
  return grouping.sections.map(({ environment, collapsed, threads }) => (
    <Fragment key={environment.environmentId}>
      <SidebarEnvironmentHeader
        environment={environment}
        collapsed={collapsed}
        count={props.sections.find(({ id }) => id === environment.environmentId)?.count ?? 0}
        onToggle={() => props.toggleEnvironment(environment.environmentId)}
      />
      {collapsed ? null : threads.map((thread) => props.renderResult(thread, indices.get(thread)!))}
    </Fragment>
  ));
}
