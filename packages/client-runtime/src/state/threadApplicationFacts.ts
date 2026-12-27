import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2Run,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";

export type ThreadApplicationFact =
  | { readonly type: "run.created" | "run.updated"; readonly run: OrchestrationV2Run }
  | { readonly type: "message.updated"; readonly message: OrchestrationV2ConversationMessage }
  | {
      readonly type: "turn-item.updated";
      readonly row: OrchestrationV2ProjectedTurnItem;
      /** Null for an omitted body or a non-assistant item. */
      readonly text: string | null;
      /** A compact delta can update an existing item but cannot establish its admission. */
      readonly continuationOnly?: true;
    };

function turnItemApplicationFact(row: OrchestrationV2ProjectedTurnItem): ThreadApplicationFact {
  return {
    type: "turn-item.updated",
    row,
    text:
      row.item.type === "assistant_message" && row.item.textOmitted !== true ? row.item.text : null,
  };
}

export function snapshotApplicationFacts(
  projection: OrchestrationV2ThreadProjection,
): ReadonlyArray<ThreadApplicationFact> {
  return [
    ...projection.runs.map((run): ThreadApplicationFact => ({ type: "run.updated", run })),
    ...projection.messages.map((message): ThreadApplicationFact => ({
      type: "message.updated",
      message,
    })),
    ...projection.visibleTurnItems.map(turnItemApplicationFact),
  ];
}

export function eventApplicationFacts(
  event: OrchestrationV2DomainEvent,
  projection: OrchestrationV2ThreadProjection,
): ReadonlyArray<ThreadApplicationFact> {
  switch (event.type) {
    case "run.created":
    case "run.updated": {
      const run = projection.runs.findLast((run) => run.id === event.payload.id);
      return run === undefined ? [] : [{ type: event.type, run }];
    }
    case "message.updated": {
      const message = projection.messages.findLast((message) => message.id === event.payload.id);
      return message === undefined ? [] : [{ type: event.type, message }];
    }
    case "turn-item.updated": {
      const row = projection.visibleTurnItems.findLast(
        (row) => row.sourceThreadId === event.threadId && row.sourceItemId === event.payload.id,
      );
      return row === undefined ? [] : [turnItemApplicationFact(row)];
    }
    default:
      return [];
  }
}

export function pageApplicationFacts(
  page: OrchestrationV2ThreadHistoryPage,
  projection: OrchestrationV2ThreadProjection,
): ReadonlyArray<ThreadApplicationFact> {
  return page.items.flatMap((incoming) => {
    const row = projection.visibleTurnItems.find(
      (row) =>
        row.sourceThreadId === incoming.sourceThreadId &&
        row.sourceItemId === incoming.sourceItemId,
    );
    return row === undefined ? [] : [turnItemApplicationFact(row)];
  });
}
