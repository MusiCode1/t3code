import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { threadKey } from "./entities.ts";

export type ThreadApplicationSource =
  | "live"
  | "catch-up"
  | "socket-snapshot"
  | "http-snapshot"
  | "page";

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

export type ThreadApplication = {
  readonly ref: ScopedThreadRef;
  /** Changes when the owning thread runtime is replaced. Cursors belong to this owner. */
  readonly owner: object;
} & (
  | {
      readonly kind: "applied";
      readonly source: ThreadApplicationSource;
      readonly sequence: number;
      readonly facts: ReadonlyArray<ThreadApplicationFact>;
    }
  | {
      readonly kind: "progress";
      readonly cursor: number;
      readonly synchronized: boolean;
      readonly available: boolean;
    }
);

type Listener = (application: ThreadApplication) => void;
const listeners = new Map<string, Set<Listener>>();
const publishers = new Map<string, { readonly current: () => ThreadApplication }>();

function notify(listener: Listener, application: ThreadApplication) {
  try {
    listener(application);
  } catch (error) {
    // An observer cannot roll back an already applied projection or break its subscription.
    queueMicrotask(() => {
      throw error;
    });
  }
}

/** Subscribe before requesting a server boundary. Mount the thread state for the same lifetime. */
export function onThreadApplication(ref: ScopedThreadRef, listener: Listener): () => void {
  const key = threadKey(ref);
  let active = listeners.get(key);
  if (active === undefined) listeners.set(key, (active = new Set()));
  active.add(listener);
  const publisher = publishers.get(key);
  if (publisher !== undefined) notify(listener, publisher.current());
  return () => {
    active.delete(listener);
    if (active.size === 0 && listeners.get(key) === active) listeners.delete(key);
  };
}

export function makeThreadApplicationPublisher(ref: ScopedThreadRef, cursor: number) {
  const key = threadKey(ref);
  const owner = {};
  let progress: Extract<ThreadApplication, { kind: "progress" }> = {
    ref,
    owner,
    kind: "progress",
    cursor,
    synchronized: false,
    available: false,
  };
  const publisher = { current: () => progress };
  publishers.set(key, publisher);
  const emit = (application: ThreadApplication) => {
    if (publishers.get(key) !== publisher) return;
    for (const listener of listeners.get(key) ?? []) notify(listener, application);
  };
  return {
    get observed() {
      return publishers.get(key) === publisher && (listeners.get(key)?.size ?? 0) > 0;
    },
    progress(nextCursor: number, synchronized: boolean, available: boolean) {
      progress = { ref, owner, kind: "progress", cursor: nextCursor, synchronized, available };
      emit(progress);
    },
    applied(
      source: ThreadApplicationSource,
      sequence: number,
      facts: ReadonlyArray<ThreadApplicationFact>,
    ) {
      if (facts.length > 0) emit({ ref, owner, kind: "applied", source, sequence, facts });
    },
    close() {
      if (publishers.get(key) !== publisher) return;
      emit({ ...progress, kind: "progress", synchronized: false, available: false });
      publishers.delete(key);
    },
  };
}

export function turnItemApplicationFact(
  row: OrchestrationV2ProjectedTurnItem,
): ThreadApplicationFact {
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
