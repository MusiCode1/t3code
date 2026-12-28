import type {
  ThreadApplicationFact,
  ThreadApplicationSource,
} from "@t3tools/client-runtime/state/threads";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { describeDynamicToolTitle } from "@t3tools/shared/toolActivity";

type ItemFact = Extract<ThreadApplicationFact, { type: "turn-item.updated" }>;
export type RunEvidence = {
  readonly createdSequence: number | null;
  run: OrchestrationV2Run;
};
export type ItemEvidence = {
  readonly runId: string | null;
  readonly sequence: number;
  readonly id: string;
  latest: ItemFact;
  raw: string | null;
  cancelled: boolean;
  processed: ItemFact | undefined;
};

/** Background work and late follow-ups wake the agent for a new reply; imports only copy old ones. */
export function startsNewReply(run: OrchestrationV2Run) {
  const kind = run.dispatchProvenance?.kind;
  return kind === "fresh" || kind === "continuation";
}

export function inProgress(run: OrchestrationV2Run) {
  return ["preparing", "queued", "starting", "running", "waiting"].includes(run.status);
}

export function itemKey(row: ItemFact["row"]) {
  return JSON.stringify([row.sourceThreadId, row.sourceItemId]);
}

/** Only the words the agent wrote about the tool, never its command or arguments. */
export function runningToolDescription(item: ItemFact["row"]["item"]) {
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

/** A joined run is read even though its start was not seen, so it has no created sequence. */
export function toolMayBeAnnounced(
  { createdSequence, run }: RunEvidence,
  { joined, after }: { readonly joined: boolean; readonly after: number },
) {
  return startsNewReply(run) && (joined || (createdSequence !== null && createdSequence > after));
}

/** Why a message must not be spoken now, or "none". Sequences at or below a mark are already past. */
export function messageRejection(
  candidate: ItemEvidence,
  evidence: RunEvidence | undefined,
  marks: {
    readonly boundary: number;
    readonly stoppedThrough: number;
    readonly skippedThrough: number;
    readonly joined: boolean;
  },
) {
  const { item } = candidate.latest.row;
  if (candidate.cancelled) return "cancelled";
  if (candidate.sequence <= marks.boundary) return "before-boundary";
  if (candidate.sequence <= marks.skippedThrough) return "cancelled";
  if (
    candidate.processed === candidate.latest &&
    (item.type !== "assistant_message" || !item.streaming)
  )
    return "processed";
  if (evidence === undefined) return "run";
  if (marks.joined) return "none";
  if (evidence.createdSequence === null) return "created";
  if (evidence.createdSequence <= marks.boundary) return "before-boundary";
  if (evidence.createdSequence <= marks.stoppedThrough) return "cancelled";
  if (candidate.sequence < evidence.createdSequence) return "before-run";
  return startsNewReply(evidence.run) ? "none" : "provenance";
}

export function newItemRejection(
  row: ItemFact["row"],
  seen: {
    readonly firstSeen: boolean;
    readonly local: boolean;
    readonly source: ThreadApplicationSource;
  },
) {
  if (!seen.firstSeen) return "first-seen";
  if (!seen.local) return "local";
  if (seen.source !== "live") return "source";
  return row.item.type === "assistant_message" ? "none" : "type";
}

export function changedItemRejection(known: ItemEvidence, fact: ItemFact, local: boolean) {
  const { item } = fact.row;
  if (!local) return "local";
  if (item.runId !== known.runId) return "run-changed";
  if (item.type !== "assistant_message") return "type";
  return fact.text !== null && known.raw !== null && !fact.text.startsWith(known.raw)
    ? "prefix"
    : "none";
}
