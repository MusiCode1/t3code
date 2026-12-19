import type { EnvironmentId } from "@t3tools/contracts";

import type { ThreadListShelfSpacerItem } from "./thread-list-shelf-anchor";
import { threadListRowsAreEqual, type ThreadListRowItem } from "./threadList";

interface ThreadListEnvironmentHeaderItem {
  readonly type: "list-environment-header";
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connected: boolean;
  readonly expanded: boolean;
  readonly count: number;
}

interface ThreadListShowMoreItem {
  readonly type: "list-show-more";
  readonly key: string;
  readonly environmentId?: EnvironmentId;
  readonly hiddenCount: number;
  readonly state?: "loading" | "failed";
}

export type GroupedThreadListRowItem =
  | ThreadListRowItem
  | ThreadListEnvironmentHeaderItem
  | ThreadListShowMoreItem;

export type ThreadListDisplayItem = GroupedThreadListRowItem | ThreadListShelfSpacerItem;

export function displayItemsAreEqual(previous: ThreadListDisplayItem, item: ThreadListDisplayItem) {
  if (previous.key !== item.key) return false;
  switch (item.type) {
    case "list-shelf-spacer":
      return previous.type === item.type;
    case "list-environment-header":
      return (
        previous.type === item.type &&
        previous.expanded === item.expanded &&
        previous.connected === item.connected &&
        previous.label === item.label &&
        previous.count === item.count
      );
    case "list-show-more":
      return (
        previous.type === item.type &&
        previous.hiddenCount === item.hiddenCount &&
        previous.state === item.state
      );
    default:
      return (
        previous.type !== "list-shelf-spacer" &&
        previous.type !== "list-show-more" &&
        previous.type !== "list-environment-header" &&
        threadListRowsAreEqual(previous, item)
      );
  }
}
