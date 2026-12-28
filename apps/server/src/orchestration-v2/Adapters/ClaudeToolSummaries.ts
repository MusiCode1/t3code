import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type * as DateTime from "effect/DateTime";

export interface ClaudeToolSummaryTarget {
  readonly nativeItemId: string;
  lastItem?: OrchestrationV2TurnItem;
  summaryTitle?: string;
}

// Summaries can follow tool results. Keep only a few recent rows, since outputs can be large.
export function rememberSettledTool(
  recent: Map<string, ClaudeToolSummaryTarget>,
  call: ClaudeToolSummaryTarget,
) {
  recent.set(call.nativeItemId, call);
  if (recent.size > 8) recent.delete(recent.keys().next().value!);
}

export function summarizeClaudeTool(
  message: { readonly summary: string; readonly preceding_tool_use_ids: readonly string[] },
  find: (id: string) => ClaudeToolSummaryTarget | undefined,
  updatedAt: DateTime.Utc,
) {
  const title = message.summary.trim();
  if (!title) return undefined;
  for (let index = message.preceding_tool_use_ids.length - 1; index >= 0; index--) {
    const call = find(message.preceding_tool_use_ids[index]!);
    if (!call?.lastItem) continue;
    call.summaryTitle = title;
    if (call.lastItem.title === title) return undefined;
    call.lastItem = { ...call.lastItem, title, updatedAt };
    return call.lastItem;
  }
  return undefined;
}
