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
