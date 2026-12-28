import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadTextDelta,
} from "@t3tools/contracts/orchestrationV2";

import type { ThreadApplicationFact } from "./threadApplicationFacts.ts";

export function textDeltaApplicationFacts(
  delta: OrchestrationV2ThreadTextDelta,
  projection: OrchestrationV2ThreadProjection,
): ReadonlyArray<ThreadApplicationFact> {
  const itemId =
    delta.target === "turn-item"
      ? delta.id
      : delta.target === "message"
        ? delta.mirrorItemId
        : undefined;
  if (itemId === undefined) return [];

  const row = projection.visibleTurnItems.findLast(
    (row) =>
      row.sourceItemId === itemId &&
      row.visibility === "local" &&
      row.sourceThreadId === projection.thread.id,
  );
  if (row?.item.type !== "assistant_message") return [];
  return [
    {
      type: "turn-item.updated",
      row,
      text: row.item.textOmitted === true ? null : row.item.text,
      continuationOnly: true,
    },
  ];
}
