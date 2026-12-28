import type { M } from "gt-i18n";
import { latestRunningWork } from "../work-log/presentation.ts";
import { buildThreadFeed, workEntryRowLabel } from "../work-log/threadFeed.ts";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import type { ThreadFeedEntry } from "../work-log/threadFeed.ts";

export function extractFeedVoiceContext(
  feed: ReadonlyArray<ThreadFeedEntry> | undefined,
  timelineItems: OrchestrationV2ThreadProjection["visibleTurnItems"] | undefined,
) {
  let latestUserPrompt: string | undefined;
  let latestAssistantMessage: { readonly id: string; readonly text: string } | undefined;
  let latestStreamingAssistantItemId:
    | OrchestrationV2ThreadProjection["visibleTurnItems"][number]["item"]["id"]
    | undefined;
  if (feed) {
    for (let i = feed.length - 1; i >= 0; i--) {
      const entry = feed[i];
      if (!entry || entry.type !== "message") continue;
      const text = entry.message.text.trim();
      if (!text) continue;
      if (!latestUserPrompt && entry.message.role === "user") {
        latestUserPrompt = text;
      } else if (!latestAssistantMessage && entry.message.role === "assistant") {
        latestAssistantMessage = { id: entry.message.id, text: entry.message.text };
      }
      if (latestUserPrompt && latestAssistantMessage) break;
    }
    return { latestUserPrompt, latestAssistantMessage, latestStreamingAssistantItemId };
  }
  if (!timelineItems) {
    return { latestUserPrompt, latestAssistantMessage, latestStreamingAssistantItemId };
  }
  for (let i = timelineItems.length - 1; i >= 0; i--) {
    const item = timelineItems[i]?.item;
    if (!item) continue;
    if (!latestUserPrompt && item.type === "user_message") {
      const text = item.text.trim();
      if (text) latestUserPrompt = text;
    } else if (!latestAssistantMessage && item.type === "assistant_message") {
      if (item.status === "running") {
        latestStreamingAssistantItemId ??= item.id;
      }
      const text = item.text.trim();
      if (text) {
        latestAssistantMessage = { id: item.messageId, text: item.text };
      }
    }
    if (latestUserPrompt && latestAssistantMessage) break;
  }
  return { latestUserPrompt, latestAssistantMessage, latestStreamingAssistantItemId };
}

export function runningToolLabel(
  feed: ReadonlyArray<ThreadFeedEntry> | undefined,
  timeline: OrchestrationV2ThreadProjection["visibleTurnItems"] | undefined,
  runId: string | undefined,
  resolve: M,
) {
  // The timeline is ungrouped. Only materialize the running tool, never the whole history.
  if (!feed) {
    const row = timeline?.findLast(
      ({ item }) =>
        item.status === "running" &&
        (!runId || item.runId === runId) &&
        (item.type === "command_execution" ||
          item.type === "file_change" ||
          item.type === "file_search" ||
          item.type === "web_search" ||
          item.type === "dynamic_tool" ||
          item.type === "approval_request"),
    );
    if (!row) return;
    feed = buildThreadFeed([row], { resolve });
  }
  for (let i = feed.length - 1; i >= 0; i--) {
    const entry = feed[i];
    if (entry?.type !== "activity-group" || (runId && entry.runId !== runId)) continue;
    const activity = latestRunningWork(entry.activities, (item) =>
      item.toolLike &&
      item.projectedItem.item.type !== "reasoning" &&
      item.projectedItem.item.status === "running"
        ? item.workEntry
        : null,
    );
    if (activity) return workEntryRowLabel(activity.workEntry, false, resolve);
  }
}
