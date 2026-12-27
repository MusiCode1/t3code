import type {
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadStreamItem,
  OrchestrationV2ThreadTextDelta,
} from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { threadKey } from "./entities.ts";
import {
  eventApplicationFacts,
  pageApplicationFacts,
  snapshotApplicationFacts,
  type ThreadApplicationFact,
} from "./threadApplicationFacts.ts";
import type { EnvironmentThreadState } from "./threadState.ts";
// fork(read-aloud-latency) import-text-delta-application-facts
import { textDeltaApplicationFacts } from "./threadTextDeltaApplications.ts";

export type { ThreadApplicationFact } from "./threadApplicationFacts.ts";

export type ThreadApplicationSource =
  | "live"
  | "catch-up"
  | "socket-snapshot"
  | "http-snapshot"
  | "page";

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

export const makeThreadApplications = Effect.fnUntraced(function* (
  ref: ScopedThreadRef,
  state: SubscriptionRef.SubscriptionRef<EnvironmentThreadState>,
  lastSequence: SubscriptionRef.SubscriptionRef<number>,
) {
  const publisher = yield* Effect.acquireRelease(
    Effect.sync(() => makeThreadApplicationPublisher(ref, SubscriptionRef.getUnsafe(lastSequence))),
    (publisher) => Effect.sync(() => publisher.close()),
  );
  let synchronized = false;
  const progress = Effect.gen(function* () {
    const current = yield* SubscriptionRef.get(state);
    publisher.progress(
      yield* SubscriptionRef.get(lastSequence),
      synchronized,
      Option.isSome(current.data) && current.status !== "deleted" && Option.isNone(current.error),
    );
  });

  return {
    progress,
    stopSync: Effect.gen(function* () {
      synchronized = false;
      yield* progress;
    }),
    markSynchronized: Effect.fn("ThreadApplications.markSynchronized")(function* (
      throughSequence: number | undefined,
    ) {
      if (throughSequence !== undefined) {
        yield* SubscriptionRef.update(lastSequence, (sequence) =>
          Math.max(sequence, throughSequence),
        );
      }
      synchronized = true;
    }),
    snapshot: Effect.fn("ThreadApplications.snapshot")(function* (
      source: "socket-snapshot" | "http-snapshot",
      projection: OrchestrationV2ThreadProjection,
    ) {
      if (publisher.observed) {
        const sequence = yield* SubscriptionRef.get(lastSequence);
        publisher.applied(source, sequence, snapshotApplicationFacts(projection));
      }
      yield* progress;
    }),
    // Capture the projection at each step, but publish only after the whole update succeeds.
    batch(source: "catch-up" | "live" | "page") {
      if (!publisher.observed) return;
      const pending: Array<{ sequence: number; facts: ReadonlyArray<ThreadApplicationFact> }> = [];
      return {
        event(
          item: Extract<OrchestrationV2ThreadStreamItem, { kind: "event" }>,
          data: EnvironmentThreadState["data"],
        ) {
          if (Option.isNone(data)) return;
          const facts = eventApplicationFacts(item.event, data.value);
          if (facts.length > 0) pending.push({ sequence: item.sequence, facts });
        },
        textDelta(item: OrchestrationV2ThreadTextDelta, data: EnvironmentThreadState["data"]) {
          if (Option.isNone(data)) return;
          const facts = textDeltaApplicationFacts(item, data.value);
          if (facts.length > 0) pending.push({ sequence: item.sequence, facts });
        },
        page(page: OrchestrationV2ThreadHistoryPage, projection: OrchestrationV2ThreadProjection) {
          const facts = pageApplicationFacts(page, projection);
          if (facts.length > 0) pending.push({ sequence: page.snapshotSequence, facts });
        },
        publish() {
          for (const { sequence, facts } of pending) publisher.applied(source, sequence, facts);
        },
      };
    },
  };
});
