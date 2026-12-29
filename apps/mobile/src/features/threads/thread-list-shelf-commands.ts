import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { showMoreOlderSettled } from "../../state/olderSettledShelf";
import type { useThreadListShelfPreferences } from "./use-thread-list-shelf-preferences";
import type { useThreadList } from "./useThreadList";

const LOCAL_SHELF_TOGGLE = {
  workingExpanded: "toggleWorkingShelf",
  snoozedExpanded: "toggleSnoozedShelf",
  settledExpanded: "toggleSettledShelf",
} as const;
type ShelfPreference = keyof typeof LOCAL_SHELF_TOGGLE;

export function threadListShelfCommands(
  list: ReturnType<typeof useThreadList>,
  preferences: Pick<
    ReturnType<typeof useThreadListShelfPreferences>,
    (typeof LOCAL_SHELF_TOGGLE)[ShelfPreference]
  >,
  toggleGrouping: (key: ShelfPreference, environmentId: EnvironmentId) => void,
  showMoreSettled: () => void,
) {
  return {
    toggle: (key: ShelfPreference, environmentId: EnvironmentId | undefined) => {
      if (environmentId === undefined) preferences[LOCAL_SHELF_TOGGLE[key]]();
      else toggleGrouping(key, environmentId);
    },
    showMore: (environmentId: EnvironmentId | undefined) => {
      if (environmentId === undefined && list.kind === "flat") {
        showMoreOlderSettled(list.olderSettledShelf, list.olderSettledFailed, showMoreSettled);
      } else if (environmentId !== undefined && list.kind === "grouped") {
        list.showMoreByEnvironment.get(environmentId)?.();
      }
    },
  };
}
