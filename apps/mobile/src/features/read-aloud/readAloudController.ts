import {
  onThreadApplication,
  type ThreadApplication,
  type ThreadApplicationFact,
} from "@t3tools/client-runtime/state/threads";
import type {
  ExecutionEnvironmentDescriptor,
  OrchestrationV2Run,
  ProviderDriverKind,
  ProviderInstanceId,
  ScopedThreadRef,
  ServerConfig,
} from "@t3tools/contracts";
import type { SpeakableLabels } from "@t3tools/voice-kit/speakable";

import { createReadAloudTextProcessor, type ReadAloudSegment } from "./readAloudText";

type UnavailableReason =
  | "connection"
  | "thread"
  | "scope"
  | "capability"
  | "configuration"
  | "identity";
export type ReadAloudState =
  | { readonly kind: "off" }
  | {
      readonly kind: "pending" | "active";
      readonly generation: string;
      readonly ref: ScopedThreadRef;
    }
  | { readonly kind: "unavailable"; readonly reason: UnavailableReason }
  | { readonly kind: "error"; readonly reason: "marker" | "text" | "subscription" };

export type ReadAloudAccess =
  | { readonly kind: "reconnecting" }
  | { readonly kind: "unavailable"; readonly reason: UnavailableReason }
  | {
      readonly kind: "ready";
      /** From the ready session's server config, never a cached route descriptor. */
      readonly environment: ExecutionEnvironmentDescriptor;
      readonly runDispatchProvenance: ServerConfig["runDispatchProvenance"];
      readonly permitted: boolean;
      readonly configured: boolean;
      readonly drivers: ReadonlyMap<ProviderInstanceId, ProviderDriverKind>;
    };

export type ReadAloudOutput =
  | { readonly kind: "segment"; readonly generation: string; readonly segment: ReadAloudSegment }
  | { readonly kind: "cancel-item"; readonly generation: string; readonly itemId: string }
  | { readonly kind: "cancel-generation"; readonly generation: string };

export type ReadAloudPorts = {
  /** One controller instance per session; this nonce also separates remounted controllers. */
  readonly sessionId: string;
  readonly locale: string;
  readonly labels: SpeakableLabels;
  readonly mountThread: (ref: ScopedThreadRef) => () => void;
  readonly access: (ref: ScopedThreadRef) => ReadAloudAccess;
  readonly watchAccess: (ref: ScopedThreadRef, listener: () => void) => () => void;
  /** Authenticated bounded loader, bound to this ref and the current ready connection. */
  readonly requestBoundary: (
    ref: ScopedThreadRef,
    signal: AbortSignal,
  ) => Promise<{ readonly ref: ScopedThreadRef; readonly snapshotSequence: number }>;
  readonly output: (output: ReadAloudOutput) => void;
  readonly stateChanged: (state: ReadAloudState) => void;
};

type ItemFact = Extract<ThreadApplicationFact, { type: "turn-item.updated" }>;
type RunEvidence = {
  readonly createdSequence: number | null;
  run: OrchestrationV2Run;
};
type ItemEvidence = {
  readonly runId: string | null;
  readonly sequence: number;
  readonly id: string;
  latest: ItemFact;
  raw: string | null;
  cancelled: boolean;
  processed: ItemFact | undefined;
};

function sameRef(left: ScopedThreadRef, right: ScopedThreadRef) {
  return left.environmentId === right.environmentId && left.threadId === right.threadId;
}

function readyIdentity(access: Extract<ReadAloudAccess, { kind: "ready" }>) {
  const environment = access.environment;
  return JSON.stringify([
    environment.environmentId,
    environment.serverVersion,
    environment.databaseMigration ?? null,
    environment.orchestrationProtocolVersion ?? null,
  ]);
}

function unavailable(access: ReadAloudAccess, ref: ScopedThreadRef): UnavailableReason | null {
  if (access.kind === "unavailable") return access.reason;
  if (access.kind === "reconnecting") return null;
  if (access.environment.environmentId !== ref.environmentId) return "identity";
  if (!access.permitted) return "scope";
  if (
    access.runDispatchProvenance !== true ||
    access.environment.capabilities.cloudVoiceSynthesis !== true
  )
    return "capability";
  return access.configured ? null : "configuration";
}

export function createReadAloudController(ports: ReadAloudPorts) {
  let state: ReadAloudState = { kind: "off" };
  let serial = 0;
  let revision = 0;
  let current: ReturnType<typeof createGeneration> | undefined;
  const setState = (next: ReadAloudState) => {
    if (JSON.stringify(state) === JSON.stringify(next)) return;
    state = next;
    ports.stateChanged(next);
  };
  const stop = (next: ReadAloudState) => {
    const operation = ++revision;
    const generation = current;
    current = undefined;
    generation?.close();
    // Cancellation callbacks can synchronously start a newer transition.
    if (revision === operation) setState(next);
    return operation;
  };

  function createGeneration(ref: ScopedThreadRef, identity: string) {
    const id = JSON.stringify([ports.sessionId, ref.environmentId, ref.threadId, ++serial]);
    const abort = new AbortController();
    const cleanups: Array<() => void> = [];
    const runs = new Map<string, RunEvidence>();
    const items = new Map<string, ItemEvidence>();
    const seenItems = new Set<string>();
    const processor = createReadAloudTextProcessor(ports);
    let owner: object | undefined;
    let cursor = -1;
    let synchronized = false;
    let available = false;
    let boundary: number | undefined;
    let requested = false;
    let closed = false;
    const owns = () => !closed && current === generation;
    const retain = (cleanup: () => void) => {
      if (owns()) cleanups.push(cleanup);
      else cleanup();
    };
    const cancelItem = (item: ItemEvidence) => {
      if (item.cancelled) return;
      item.cancelled = true;
      processor.forgetItem(item.id);
      ports.output({ kind: "cancel-item", generation: id, itemId: item.id });
    };
    const reconcile = () => {
      if (!owns()) return;
      const access = ports.access(ref);
      if (!owns()) return;
      const reason =
        access.kind === "ready" && readyIdentity(access) !== identity
          ? "identity"
          : unavailable(access, ref);
      if (reason !== null) {
        stop({ kind: "unavailable", reason });
        return;
      }
      if (
        boundary === undefined ||
        cursor < boundary ||
        !synchronized ||
        !available ||
        access.kind !== "ready"
      ) {
        setState({ kind: "pending", generation: id, ref });
        return;
      }
      setState({ kind: "active", generation: id, ref });
      for (const candidate of items.values()) {
        if (!owns()) return;
        const evidence = candidate.runId === null ? undefined : runs.get(candidate.runId);
        if (
          candidate.cancelled ||
          candidate.sequence <= boundary ||
          candidate.processed === candidate.latest ||
          evidence === undefined ||
          evidence.createdSequence === null ||
          evidence.createdSequence <= boundary ||
          candidate.sequence < evidence.createdSequence ||
          evidence.run.dispatchProvenance?.kind !== "fresh"
        )
          continue;
        const { row, text } = candidate.latest;
        const item = row.item;
        if (item.type !== "assistant_message" || text === null) continue;
        if (item.phase === "commentary" || item.delivery === "async") {
          cancelItem(candidate);
          continue;
        }
        const driver = access.drivers.get(evidence.run.providerInstanceId);
        if (
          item.phase === undefined &&
          item.streaming &&
          (driver === undefined || driver === "codex")
        ) {
          continue;
        }
        try {
          const update = processor.update({
            itemId: candidate.id,
            text,
            completed: !item.streaming,
          });
          candidate.processed = candidate.latest;
          if (update.kind === "cancel-item") cancelItem(candidate);
          else
            for (const segment of update.segments) {
              if (!owns() || candidate.cancelled) return;
              ports.output({ kind: "segment", generation: id, segment });
            }
        } catch {
          stop({ kind: "error", reason: "text" });
          return;
        }
      }
    };
    const request = () => {
      if (!owns() || requested || owner === undefined || ports.access(ref).kind !== "ready") return;
      if (!owns()) return;
      requested = true;
      const requestOwner = owner;
      void (async () => {
        try {
          const marker = await ports.requestBoundary(ref, abort.signal);
          if (!owns() || owner !== requestOwner) return;
          if (
            !sameRef(marker.ref, ref) ||
            !Number.isSafeInteger(marker.snapshotSequence) ||
            marker.snapshotSequence < 0
          ) {
            stop({ kind: "error", reason: "marker" });
            return;
          }
          boundary = marker.snapshotSequence;
          reconcile();
        } catch {
          if (owns() && owner === requestOwner) stop({ kind: "error", reason: "marker" });
        }
      })();
    };
    const apply = (application: ThreadApplication) => {
      if (!owns() || !sameRef(application.ref, ref)) return;
      if (owner !== undefined && application.owner !== owner) {
        stop({ kind: "unavailable", reason: "identity" });
        return;
      }
      owner = application.owner;
      if (application.kind === "progress") {
        if (available && !application.available) {
          stop({ kind: "unavailable", reason: "thread" });
          return;
        }
        if (application.cursor < cursor) {
          stop({ kind: "unavailable", reason: "identity" });
          return;
        }
        cursor = application.cursor;
        synchronized = application.synchronized;
        available = application.available;
      } else {
        for (const fact of application.facts) {
          if (!owns()) return;
          if (fact.type === "run.created" || fact.type === "run.updated") {
            if (fact.run.threadId !== ref.threadId) continue;
            const previous = runs.get(fact.run.id);
            runs.set(fact.run.id, {
              createdSequence:
                previous === undefined
                  ? fact.type === "run.created" &&
                    application.source === "live" &&
                    fact.run.dispatchProvenance?.kind === "fresh"
                    ? application.sequence
                    : null
                  : previous.createdSequence,
              run: fact.run,
            });
          } else if (fact.type === "turn-item.updated") {
            const row = fact.row;
            const key = JSON.stringify([row.sourceThreadId, row.sourceItemId]);
            const local =
              row.visibility === "local" &&
              row.sourceThreadId === ref.threadId &&
              row.item.threadId === ref.threadId &&
              row.sourceItemId === row.item.id;
            const firstSeen = !seenItems.has(key);
            seenItems.add(key);
            let item = items.get(key);
            if (item === undefined) {
              if (
                !firstSeen ||
                !local ||
                application.source !== "live" ||
                row.item.type !== "assistant_message"
              )
                continue;
              item = {
                runId: row.item.runId,
                sequence: application.sequence,
                id: JSON.stringify([id, row.sourceThreadId, row.sourceItemId]),
                latest: fact,
                raw: fact.text,
                cancelled: false,
                processed: undefined,
              };
              items.set(key, item);
            } else if (!item.cancelled) {
              if (
                !local ||
                row.item.runId !== item.runId ||
                row.item.type !== "assistant_message" ||
                (fact.text !== null && item.raw !== null && !fact.text.startsWith(item.raw))
              ) {
                cancelItem(item);
              } else {
                if (fact.text !== null) item.raw = fact.text;
                item.latest = fact;
              }
            }
            if (
              row.item.type === "assistant_message" &&
              (row.item.phase === "commentary" ||
                row.item.delivery === "async" ||
                row.item.status === "cancelled" ||
                row.item.status === "interrupted" ||
                row.item.status === "failed")
            )
              cancelItem(item);
          }
        }
      }
      reconcile();
      request();
    };
    const generation = {
      start() {
        if (!owns()) return;
        retain(ports.mountThread(ref));
        if (!owns()) return;
        retain(onThreadApplication(ref, apply));
        if (!owns()) return;
        retain(
          ports.watchAccess(ref, () => {
            reconcile();
            request();
          }),
        );
        reconcile();
        request();
      },
      close() {
        closed = true;
        abort.abort();
        for (const cleanup of cleanups.splice(0).reverse()) cleanup();
        processor.clear();
        runs.clear();
        items.clear();
        seenItems.clear();
        ports.output({ kind: "cancel-generation", generation: id });
      },
      id,
    };
    return generation;
  }

  return {
    get state(): ReadAloudState {
      return state;
    },
    enable(ref: ScopedThreadRef) {
      const operation = stop({ kind: "off" });
      if (revision !== operation) return;
      const access = ports.access(ref);
      if (revision !== operation) return;
      const reason =
        unavailable(access, ref) ?? (access.kind === "reconnecting" ? "connection" : null);
      if (reason !== null) {
        setState({ kind: "unavailable", reason });
        return;
      }
      if (access.kind !== "ready") return;
      const generation = createGeneration({ ...ref }, readyIdentity(access));
      current = generation;
      setState({ kind: "pending", generation: generation.id, ref });
      try {
        generation.start();
      } catch {
        if (current === generation) stop({ kind: "error", reason: "subscription" });
      }
    },
    disable() {
      stop({ kind: "off" });
    },
  };
}
