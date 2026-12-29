import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { OlderSettledScope } from "@t3tools/client-runtime/state/threads";

import type { useOlderSettledShelf } from "../../state/olderSettledShelf";
import type { GroupedThreadListRowItem } from "./threadList";

export function unloadedFlatSettledCount(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  scopes: ReadonlyArray<OlderSettledScope>,
  unloadedCount: ReturnType<typeof useOlderSettledShelf>["unloadedCount"],
): number {
  return unloadedCount(
    threads.filter((thread) =>
      scopes.some(
        (scope) =>
          scope.environmentId === thread.environmentId &&
          (scope.projectIds === null || scope.projectIds.includes(thread.projectId)),
      ),
    ),
  );
}

export function flatThreadListShowMore(
  hiddenCount: number,
  loading: boolean,
  failed: boolean,
): Extract<GroupedThreadListRowItem, { type: "list-show-more" }> | null {
  if (hiddenCount <= 0) return null;
  return {
    type: "list-show-more",
    key: "list-show-more",
    hiddenCount,
    ...(loading ? { state: "loading" } : failed ? { state: "failed" } : {}),
  };
}
