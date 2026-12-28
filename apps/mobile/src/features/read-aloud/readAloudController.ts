import {
  onThreadApplication,
  type ThreadApplication,
  type ThreadApplicationFact,
} from "@t3tools/client-runtime/state/threads";
import type {
  ExecutionEnvironmentDescriptor,
  ScopedThreadRef,
} from "@t3tools/contracts/environment";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import type { ServerConfig } from "@t3tools/contracts/server";
import type { SpeakableLabels } from "@t3tools/voice-kit/speakable";

import type { ReadAloudCapture } from "./readAloudDiagnostic";
import {
  createReadAloudTextProcessor,
  type ReadAloudSegment,
  type ReadAloudSelection,
} from "./readAloudText";
import { describeDynamicToolTitle } from "@t3tools/shared/toolActivity";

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
    };

export type ReadAloudOutput =
  | { readonly kind: "segment"; readonly generation: string; readonly segment: ReadAloudSegment }
  | { readonly kind: "cancel-item"; readonly generation: string; readonly itemId: string }
  | { readonly kind: "cancel-generation"; readonly generation: string };

export type ReadAloudPorts = {
  /** One controller instance per session; this nonce also separates remounted controllers. */
  readonly sessionId: string;
  readonly capture?: ReadAloudCapture;
  readonly locale: string;
  readonly labels: SpeakableLabels;
  readonly maxSegmentCodePoints?: number;
  readonly canAnnounce?: () => boolean;
  readonly toolDescriptions?: { readonly enabled: () => boolean; readonly now: () => number };
  readonly mountThread: (ref: ScopedThreadRef) => () => void;
  /** What the client already holds when reading starts, so the reply in progress can be joined. */
  readonly currentFacts?: (ref: ScopedThreadRef) => ReadonlyArray<ThreadApplicationFact>;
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

/** Background work and late follow-ups wake the agent for a new reply; imports only copy old ones. */
function startsNewReply(run: OrchestrationV2Run) {
  const kind = run.dispatchProvenance?.kind;
  return kind === "fresh" || kind === "continuation";
}

function inProgress(run: OrchestrationV2Run) {
  return ["preparing", "queued", "starting", "running", "waiting"].includes(run.status);
}

function itemKey(row: ItemFact["row"]) {
  return JSON.stringify([row.sourceThreadId, row.sourceItemId]);
}

// Rough spoken length; only decides whether a tool description would queue behind other speech.
const SPEECH_MS = 70;
const TOOL_GAP_MS = 3_000;

/** Only the words the agent wrote about the tool, never its command or arguments. */
function runningToolDescription(item: ItemFact["row"]["item"]) {
  if (item.status !== "running") return;
  const description =
    item.type === "command_execution"
      ? item.description?.trim()
      : item.type === "dynamic_tool"
        ? describedToolTitle(item.toolName, item.input)
        : undefined;
  return description ? { id: item.id, runId: item.runId, description } : undefined;
}

function describedToolTitle(toolName: string | null, input: unknown) {
  const title = describeDynamicToolTitle(toolName, input);
  return title?.kind === "title" ? title.title : undefined;
}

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
    ports.capture?.record("state", { state: next.kind });
    ports.stateChanged(next);
  };
  const stop = (next: ReadAloudState) => {
    const operation = ++revision;
    ports.capture?.record("state", {
      state: next.kind,
      rejectionReason: "reason" in next ? next.reason : undefined,
    });
    const generation = current;
    current = undefined;
    generation?.close();
    // Cancellation callbacks can synchronously start a newer transition.
    if (revision === operation) setState(next);
    return operation;
  };

  function createGeneration(ref: ScopedThreadRef, identity: string) {
    const id = JSON.stringify([ports.sessionId, ref.environmentId, ref.threadId, ++serial]);
    ports.capture?.bind(id);
    const abort = new AbortController();
    const cleanups: Array<() => void> = [];
    const runs = new Map<string, RunEvidence>();
    const items = new Map<string, ItemEvidence>();
    const seenItems = new Set<string>();
    /** Runs whose earlier messages are not read: reading, or a recording, began in the middle. */
    const joinedRuns = new Set<string>();
    let selection: ReadAloudSelection | undefined;
    let selectionSerial = 0;
    let tool: ReturnType<typeof runningToolDescription>;
    let toolSequence = -1;
    const announcedTools = new Set<string>();
    let speechEndsAt = 0;
    const processor = createReadAloudTextProcessor(ports);
    let owner: object | undefined;
    let cursor = -1;
    let stoppedThrough = -1;
    let skippedThrough = -1;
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
    const emit = (segment: ReadAloudSegment) => {
      if (ports.toolDescriptions) {
        speechEndsAt =
          Math.max(ports.toolDescriptions.now(), speechEndsAt) + segment.text.length * SPEECH_MS;
      }
      ports.output({ kind: "segment", generation: id, segment });
    };
    /** Tools run faster than speech, so a description that cannot be heard now is dropped. */
    const announceTool = (after: number) => {
      const next = tool;
      if (!next || !ports.toolDescriptions?.enabled()) return;
      const created = next.runId === null ? undefined : runs.get(next.runId);
      if (
        toolSequence <= after ||
        created === undefined ||
        (!joinedRuns.has(created.run.id) &&
          (created.createdSequence === null ||
            created.createdSequence <= Math.max(after, stoppedThrough))) ||
        !startsNewReply(created.run)
      )
        return;
      tool = undefined;
      announcedTools.add(next.id);
      if (
        ports.canAnnounce?.() === false ||
        ports.toolDescriptions.now() < speechEndsAt + TOOL_GAP_MS
      )
        return;
      const update = processor.update({
        itemId: JSON.stringify([id, "tool", next.id]),
        text: next.description,
        completed: true,
      });
      if (update.kind === "segments") for (const segment of update.segments) emit(segment);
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
        ports.capture?.record("candidate", { rejectionReason: reason });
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
        ports.capture?.record("candidate", {
          boundary,
          cursor,
          synchronized,
          available,
          rejectionReason:
            boundary === undefined || cursor < boundary
              ? "boundary"
              : !synchronized
                ? "synchronization"
                : !available
                  ? "availability"
                  : "access",
        });
        setState({ kind: "pending", generation: id, ref });
        return;
      }
      setState({ kind: "active", generation: id, ref });
      for (const candidate of items.values()) {
        if (!owns()) return;
        const { row, text } = candidate.latest;
        const item = row.item;
        const evidence = candidate.runId === null ? undefined : runs.get(candidate.runId);
        const joined = evidence !== undefined && joinedRuns.has(evidence.run.id);
        const rejectionReason = candidate.cancelled
          ? "cancelled"
          : candidate.sequence <= boundary
            ? "before-boundary"
            : candidate.sequence <= skippedThrough
              ? "cancelled"
              : candidate.processed === candidate.latest &&
                  (item.type !== "assistant_message" || !item.streaming)
                ? "processed"
                : evidence === undefined
                  ? "run"
                  : joined
                    ? "none"
                    : evidence.createdSequence === null
                      ? "created"
                      : evidence.createdSequence <= boundary
                        ? "before-boundary"
                        : evidence.createdSequence <= stoppedThrough
                          ? "cancelled"
                          : candidate.sequence < evidence.createdSequence
                            ? "before-run"
                            : !startsNewReply(evidence.run)
                              ? "provenance"
                              : "none";
        ports.capture?.record("candidate", {
          item: candidate.id,
          run: candidate.runId,
          sequence: candidate.sequence,
          boundary,
          createdSequence: evidence?.createdSequence,
          rejectionReason,
        });
        if (rejectionReason !== "none" || evidence === undefined) continue;
        ports.capture?.record("item", {
          item: candidate.id,
          phase: item.type === "assistant_message" ? item.phase : undefined,
          delivery: item.type === "assistant_message" ? item.delivery : undefined,
          streaming: item.type === "assistant_message" ? item.streaming : undefined,
          status: item.status,
          omitted: text === null,
          textLength: text?.length,
          rejectionReason:
            item.type !== "assistant_message" ? "type" : text === null ? "body" : "none",
        });
        if (item.type !== "assistant_message" || text === null) continue;
        // Media3 can start the next attached source without a JS acknowledgement.
        // Keep later replies behind an open reply until all of its segments are reserved.
        if (candidate.processed === candidate.latest) return;
        try {
          ports.capture?.record("processor", {
            item: candidate.id,
            processorCalled: true,
            completed: !item.streaming,
          });
          const update = processor.update({
            itemId: candidate.id,
            text,
            completed: !item.streaming,
          });
          ports.capture?.record("processor", {
            item: candidate.id,
            result: update.kind,
            segmentCount: update.kind === "segments" ? update.segments.length : 0,
          });
          candidate.processed = candidate.latest;
          if (update.kind === "cancel-item") cancelItem(candidate);
          else
            for (const segment of update.segments) {
              if (!owns() || candidate.cancelled) return;
              ports.capture?.record("segment-output", { item: segment.itemId });
              emit(segment);
            }
        } catch {
          stop({ kind: "error", reason: "text" });
          return;
        }
        if (item.streaming && !candidate.cancelled) return;
      }
      if (!owns()) return;
      announceTool(boundary);
      if (!owns() || !selection) return;
      const input = selection;
      selection = undefined;
      const selectedSerial = ++selectionSerial;
      const itemId = JSON.stringify([id, "selection", selectedSerial]);
      try {
        for (const segment of processor.selection(itemId, input)) {
          if (!owns() || selectionSerial !== selectedSerial) return;
          emit(segment);
        }
      } catch {
        if (owns()) stop({ kind: "error", reason: "text" });
      }
    };
    const request = () => {
      const rejectionReason = !owns()
        ? "closed"
        : requested
          ? "duplicate"
          : owner === undefined
            ? "owner"
            : ports.access(ref).kind !== "ready"
              ? "access"
              : "none";
      ports.capture?.record("boundary", { rejectionReason });
      if (rejectionReason !== "none") return;
      if (!owns()) return;
      requested = true;
      const requestOwner = owner;
      void (async () => {
        try {
          ports.capture?.record("boundary", { result: "start" });
          const marker = await ports.requestBoundary(ref, abort.signal);
          ports.capture?.record("boundary", {
            result: "success",
            boundary: marker.snapshotSequence,
            matches: sameRef(marker.ref, ref),
          });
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
          ports.capture?.record("boundary", {
            result: abort.signal.aborted ? "cancelled" : "failure",
          });
          if (owns() && owner === requestOwner) stop({ kind: "error", reason: "marker" });
        }
      })();
    };
    const apply = (application: ThreadApplication) => {
      if (!owns() || !sameRef(application.ref, ref)) return;
      ports.capture?.record("application", {
        owner: application.owner,
        rejectionReason: owner !== undefined && application.owner !== owner ? "owner" : "none",
      });
      if (owner !== undefined && application.owner !== owner) {
        stop({ kind: "unavailable", reason: "identity" });
        return;
      }
      owner = application.owner;
      if (application.kind === "progress") {
        if (available && !application.available) {
          ports.capture?.record("progress", { rejectionReason: "thread" });
          stop({ kind: "unavailable", reason: "thread" });
          return;
        }
        if (application.cursor < cursor) {
          ports.capture?.record("progress", { rejectionReason: "cursor" });
          stop({ kind: "unavailable", reason: "identity" });
          return;
        }
        cursor = application.cursor;
        synchronized = application.synchronized;
        available = application.available;
        ports.capture?.record("progress", { owner, cursor, synchronized, available, boundary });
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
                    startsNewReply(fact.run)
                    ? application.sequence
                    : null
                  : previous.createdSequence,
              run: fact.run,
            });
            ports.capture?.record("run", {
              owner,
              run: fact.run.id,
              source: application.source,
              sequence: application.sequence,
              factType: fact.type,
              provenanceKind: fact.run.dispatchProvenance?.kind,
              createdSequence: runs.get(fact.run.id)?.createdSequence,
              boundary,
            });
          } else if (fact.type === "turn-item.updated") {
            const row = fact.row;
            const key = itemKey(row);
            const local =
              row.visibility === "local" &&
              row.sourceThreadId === ref.threadId &&
              row.item.threadId === ref.threadId &&
              row.sourceItemId === row.item.id;
            if (local && application.source === "live" && !announcedTools.has(row.item.id)) {
              const next = runningToolDescription(row.item);
              if (next) {
                tool = next;
                toolSequence = application.sequence;
              } else if (tool?.id === row.item.id) tool = undefined;
            }
            const firstSeen = !seenItems.has(key);
            // Claude first reports a progress update as reasoning, then as a message with the same ID.
            if (row.item.type === "assistant_message") seenItems.add(key);
            let item = items.get(key);
            if (item === undefined) {
              if (fact.continuationOnly) continue;
              const rejectionReason = !firstSeen
                ? "first-seen"
                : !local
                  ? "local"
                  : application.source !== "live"
                    ? "source"
                    : row.item.type !== "assistant_message"
                      ? "type"
                      : "none";
              ports.capture?.record("item", {
                owner,
                item: JSON.stringify([id, row.sourceThreadId, row.sourceItemId]),
                run: row.item.runId,
                source: application.source,
                sequence: application.sequence,
                factType: fact.type,
                firstSeen,
                local,
                rejectionReason,
                omitted: fact.text === null,
                textLength: fact.text?.length,
                phase: row.item.type === "assistant_message" ? row.item.phase : undefined,
                delivery: row.item.type === "assistant_message" ? row.item.delivery : undefined,
                streaming: row.item.type === "assistant_message" ? row.item.streaming : undefined,
                status: row.item.status,
              });
              if (rejectionReason !== "none") continue;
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
              const rejectionReason = !local
                ? "local"
                : row.item.runId !== item.runId
                  ? "run-changed"
                  : row.item.type !== "assistant_message"
                    ? "type"
                    : fact.text !== null && item.raw !== null && !fact.text.startsWith(item.raw)
                      ? "prefix"
                      : "none";
              ports.capture?.record("item", {
                item: item.id,
                run: item.runId,
                firstSeen,
                local,
                source: application.source,
                sequence: application.sequence,
                rejectionReason,
                prefixMatches:
                  rejectionReason === "prefix"
                    ? false
                    : rejectionReason === "none" && fact.text !== null && item.raw !== null
                      ? true
                      : undefined,
              });
              if (rejectionReason !== "none") {
                cancelItem(item);
              } else {
                if (fact.text !== null) item.raw = fact.text;
                item.latest = fact;
              }
            }
            if (
              row.item.type === "assistant_message" &&
              (row.item.delivery === "async" ||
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
        for (const fact of ports.currentFacts?.(ref) ?? []) {
          if (fact.type === "run.updated" && fact.run.threadId === ref.threadId) {
            if (!inProgress(fact.run) || !startsNewReply(fact.run)) continue;
            joinedRuns.add(fact.run.id);
            runs.set(fact.run.id, { createdSequence: null, run: fact.run });
          } else if (fact.type === "turn-item.updated") {
            const { item } = fact.row;
            // A message still being written is read in full once it changes.
            if (item.type === "assistant_message" && !item.streaming)
              seenItems.add(itemKey(fact.row));
          }
        }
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
      enqueueSelection(input: ReadAloudSelection) {
        selection = input;
        reconcile();
      },
      stopCurrent() {
        selection = undefined;
        selectionSerial++;
        stoppedThrough = cursor;
        joinedRuns.clear();
        tool = undefined;
        for (const item of items.values()) processor.forgetItem(item.id);
      },
      /** A message sent into a working run gets its answer there, so a stop must not outlive it. */
      continueReply() {
        if (stoppedThrough < 0) return;
        skippedThrough = cursor;
        for (const { run } of runs.values())
          if (inProgress(run) && startsNewReply(run)) joinedRuns.add(run.id);
      },
      close() {
        closed = true;
        ports.capture?.end("closed");
        abort.abort();
        for (const cleanup of cleanups.splice(0).reverse()) cleanup();
        processor.clear();
        runs.clear();
        items.clear();
        seenItems.clear();
        joinedRuns.clear();
        announcedTools.clear();
        selection = undefined;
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
    enqueueSelection(input: ReadAloudSelection) {
      current?.enqueueSelection(input);
    },
    stopCurrent() {
      current?.stopCurrent();
    },
    continueReply() {
      current?.continueReply();
    },
    disable() {
      stop({ kind: "off" });
    },
  };
}
