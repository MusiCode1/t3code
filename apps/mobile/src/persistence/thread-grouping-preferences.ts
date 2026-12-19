import { EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const isThreadListActiveCollapsedScopes = Schema.is(Schema.Array(Schema.NullOr(EnvironmentId)));

const ThreadListEnvironmentGrouping = Schema.Struct({
  order: Schema.optional(Schema.Array(EnvironmentId)),
  collapsed: Schema.optional(Schema.Array(EnvironmentId)),
  workingExpanded: Schema.optional(Schema.Array(EnvironmentId)),
  snoozedExpanded: Schema.optional(Schema.Array(EnvironmentId)),
  settledExpanded: Schema.optional(Schema.Array(EnvironmentId)),
});
export type ThreadListEnvironmentGrouping = typeof ThreadListEnvironmentGrouping.Type;
const isThreadListEnvironmentGrouping = Schema.is(ThreadListEnvironmentGrouping);

export interface ThreadGroupingPreferences {
  readonly threadListActiveCollapsedScopes?: ReadonlyArray<EnvironmentId | null>;
  readonly sidebarEnvironmentGroupingEnabled?: boolean;
  readonly threadListEnvironmentGrouping?: ThreadListEnvironmentGrouping;
}

export function readThreadGroupingPreferences(
  parsed: ThreadGroupingPreferences,
): ThreadGroupingPreferences {
  return {
    ...(isThreadListActiveCollapsedScopes(parsed.threadListActiveCollapsedScopes)
      ? { threadListActiveCollapsedScopes: parsed.threadListActiveCollapsedScopes }
      : {}),
    ...(typeof parsed.sidebarEnvironmentGroupingEnabled === "boolean"
      ? { sidebarEnvironmentGroupingEnabled: parsed.sidebarEnvironmentGroupingEnabled }
      : {}),
    ...(isThreadListEnvironmentGrouping(parsed.threadListEnvironmentGrouping)
      ? { threadListEnvironmentGrouping: parsed.threadListEnvironmentGrouping }
      : {}),
  };
}
