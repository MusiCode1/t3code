import { useMemo } from "react";

import type { GroupedThreadListRowItem } from "./groupedThreadRows";
import { insertThreadListShelfSpacer } from "./thread-list-shelf-anchor";
import { partitionWorkingShelf } from "./threadList";
import type { useThreadList } from "./useThreadList";

export function useThreadListDisplay(
  list: ReturnType<typeof useThreadList>,
  options: {
    readonly settledShelfExpanded: boolean;
    readonly surface: "home" | "sidebar";
    readonly stickyShelf?: {
      readonly enabled: boolean;
      readonly expanded: boolean;
      readonly disabled: boolean;
    };
  },
) {
  const { groupedList, layout, items, olderSettledFailed, olderSettledShelf } = list;
  const { enabled, items: sections } = groupedList;
  const { stickyShelf, settledShelfExpanded } = options;
  const sticky = stickyShelf?.enabled ?? false;
  const expanded = stickyShelf?.expanded ?? false;
  const disabled = stickyShelf?.disabled ?? false;
  const { items: main, working } = useMemo(
    () =>
      enabled
        ? { items: sections, working: [] }
        : partitionWorkingShelf(items, sticky, { expanded, disabled }),
    [enabled, sections, items, sticky, expanded, disabled],
  );
  // Home uses a footer. The navigation sidebar keeps Show more in the scrollable rows.
  const showMore = !enabled && settledShelfExpanded && layout.hiddenSettledCount > 0;
  const inline = options.surface === "sidebar";
  const base: readonly GroupedThreadListRowItem[] =
    inline && showMore
      ? [
          ...main,
          {
            type: "list-show-more",
            key: "list-show-more",
            hiddenCount: layout.hiddenSettledCount,
            ...(olderSettledShelf.loading
              ? { state: "loading" as const }
              : olderSettledFailed
                ? { state: "failed" as const }
                : {}),
          },
        ]
      : main;
  return {
    grouped: enabled,
    base,
    rows: enabled ? base : insertThreadListShelfSpacer(base),
    working,
    showMoreFooter: !inline && showMore,
    showEmpty: groupedList.showEmpty,
    showMoreByEnvironment: groupedList.showMoreByEnvironment,
  };
}
