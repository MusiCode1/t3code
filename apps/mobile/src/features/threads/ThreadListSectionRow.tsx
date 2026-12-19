import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { Pressable } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useUiLanguage } from "../../i18n";
import type { useHomeThreadListFilters } from "../home/home-environment-grouping";
import type { useThreadListShelfPreferences } from "./use-thread-list-shelf-preferences";
import type { GroupedThreadListRowItem } from "./groupedThreadRows";
import {
  ThreadListActiveShelfHeader,
  ThreadListSettledShelfHeader,
  ThreadListShowMoreRow,
  ThreadListSnoozedShelfHeader,
  ThreadListWorkingShelfHeader,
} from "./thread-list-items";

function ThreadListEnvironmentHeader(props: {
  readonly label: string;
  readonly count: number;
  readonly expanded: boolean;
  readonly connected: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const { direction } = useUiLanguage();
  const { label, count } = props;
  const status = props.connected ? null : gt`Not connected`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: props.expanded }}
      onPress={props.onToggle}
      className="min-h-12 flex-row items-center gap-2 border-b border-border-subtle px-5"
      style={({ pressed }) => ({ direction, opacity: pressed ? 0.6 : 1 })}
    >
      <Text
        className="min-w-0 flex-1 text-sm font-t3-medium text-foreground"
        style={{ textAlign: "start", writingDirection: direction }}
        numberOfLines={1}
      >
        {label}
      </Text>
      {status === null ? null : <Text className="text-xs text-foreground-muted">{status}</Text>}
      <Text className="text-xs tabular-nums text-foreground-muted">{count}</Text>
      <SymbolView
        name="chevron.down"
        size={12}
        tintColorClassName="accent-foreground-muted"
        style={{
          transform: [
            { rotate: props.expanded ? "0deg" : direction === "rtl" ? "90deg" : "-90deg" },
          ],
        }}
      />
    </Pressable>
  );
}

type SectionRow = Extract<
  GroupedThreadListRowItem,
  {
    readonly type: "list-environment-header" | "list-show-more" | `list-${string}-shelf`;
  }
>;

export function ThreadListSectionRow(props: {
  readonly item: SectionRow;
  readonly pane: "sidebar" | "screen";
  readonly toggleGrouping: ReturnType<typeof useHomeThreadListFilters>["toggleGrouping"];
  readonly shelves: Pick<
    ReturnType<typeof useThreadListShelfPreferences>,
    "toggleActiveShelf" | "toggleWorkingShelf" | "toggleSnoozedShelf" | "toggleSettledShelf"
  >;
  readonly showMoreByEnvironment: ReadonlyMap<EnvironmentId, () => void>;
  readonly showMore?: () => void;
}) {
  const { item, pane, toggleGrouping } = props;
  const { environmentId } = item;
  if (item.type === "list-environment-header") {
    return (
      <ThreadListEnvironmentHeader
        label={item.label}
        count={item.count}
        expanded={item.expanded}
        connected={item.connected}
        onToggle={() => toggleGrouping("collapsed", item.environmentId)}
      />
    );
  }
  if (item.type === "list-show-more") {
    return (
      <ThreadListShowMoreRow
        pane={pane}
        hiddenCount={item.hiddenCount}
        {...(item.state === undefined ? {} : { state: item.state })}
        onPress={() => {
          if (environmentId === undefined) props.showMore?.();
          else props.showMoreByEnvironment.get(environmentId)?.();
        }}
      />
    );
  }
  const header = { count: item.count, disabled: item.disabled, expanded: item.expanded, pane };
  switch (item.type) {
    case "list-active-shelf":
      return (
        <ThreadListActiveShelfHeader
          {...header}
          onToggle={() => props.shelves.toggleActiveShelf(environmentId ?? null)}
        />
      );
    case "list-working-shelf":
      return (
        <ThreadListWorkingShelfHeader
          {...header}
          onToggle={
            environmentId === undefined
              ? props.shelves.toggleWorkingShelf
              : () => toggleGrouping("workingExpanded", environmentId)
          }
        />
      );
    case "list-snoozed-shelf":
      return (
        <ThreadListSnoozedShelfHeader
          {...header}
          onToggle={
            environmentId === undefined
              ? props.shelves.toggleSnoozedShelf
              : () => toggleGrouping("snoozedExpanded", environmentId)
          }
        />
      );
    case "list-settled-shelf":
      return (
        <ThreadListSettledShelfHeader
          {...header}
          onToggle={
            environmentId === undefined
              ? props.shelves.toggleSettledShelf
              : () => toggleGrouping("settledExpanded", environmentId)
          }
        />
      );
  }
}
