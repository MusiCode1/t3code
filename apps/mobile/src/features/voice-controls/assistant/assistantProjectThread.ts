import type { AssistantEnvironmentStatus } from "./assistantTarget";

export const ASSISTANT_RECENT_WINDOW_MS = 30 * 60 * 1000;
export const EMPTY_ASSISTANT_THREAD_TITLE = "New thread";

export interface AssistantProjectRef {
  readonly environmentId: string;
  readonly projectId: string;
}

export interface AssistantProjectThreadCandidate {
  readonly environmentId: string;
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly createdAt: string;
  readonly latestUserAuthoredMessageAt?: string | null;
  readonly archivedAt?: string | null;
  readonly deletedAt?: string | null;
  readonly delegatedFrom?: unknown;
}

export type AssistantProjectSelection<T extends AssistantProjectThreadCandidate> =
  | { readonly kind: "existing"; readonly thread: T; readonly reason: "recent" | "empty" }
  | { readonly kind: "create" };

function parseTime(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export function isUnusedAssistantThread(thread: AssistantProjectThreadCandidate): boolean {
  return (
    thread.title === EMPTY_ASSISTANT_THREAD_TITLE &&
    parseTime(thread.latestUserAuthoredMessageAt) === null
  );
}

/**
 * Continues a user-authored thread from the last 30 minutes (ignoring agent-only runs),
 * otherwise reuses an unused "New thread", otherwise requests a new empty thread.
 */
export function pickAssistantProjectThread<T extends AssistantProjectThreadCandidate>(input: {
  readonly project: AssistantProjectRef;
  readonly threads: ReadonlyArray<T>;
  readonly nowMs: number;
  readonly windowMs?: number;
  readonly excludeThreadId?: string;
}): AssistantProjectSelection<T> {
  const windowMs = input.windowMs ?? ASSISTANT_RECENT_WINDOW_MS;
  const eligible = input.threads.filter(
    (thread) =>
      thread.environmentId === input.project.environmentId &&
      thread.projectId === input.project.projectId &&
      !thread.archivedAt &&
      !thread.deletedAt &&
      !thread.delegatedFrom &&
      thread.id !== input.excludeThreadId,
  );

  let bestRecent: { readonly thread: T; readonly atMs: number } | null = null;
  for (const thread of eligible) {
    const userAt = parseTime(thread.latestUserAuthoredMessageAt);
    if (userAt === null) continue;
    if (input.nowMs - userAt > windowMs) continue;
    if (!bestRecent || userAt > bestRecent.atMs) {
      bestRecent = { thread, atMs: userAt };
    }
  }
  if (bestRecent) {
    return { kind: "existing", thread: bestRecent.thread, reason: "recent" };
  }

  let bestEmpty: { readonly thread: T; readonly atMs: number } | null = null;
  for (const thread of eligible) {
    if (!isUnusedAssistantThread(thread)) continue;
    const createdMs = parseTime(thread.createdAt) ?? 0;
    if (!bestEmpty || createdMs > bestEmpty.atMs) {
      bestEmpty = { thread, atMs: createdMs };
    }
  }
  if (bestEmpty) {
    return { kind: "existing", thread: bestEmpty.thread, reason: "empty" };
  }

  return { kind: "create" };
}

export type AssistantProjectStatus =
  | "loading"
  | "ready"
  | "offline"
  | "denied"
  | "missing"
  | "unsupported";

export function resolveAssistantProjectStatus(input: {
  readonly catalogReady: boolean;
  readonly environmentStatus: AssistantEnvironmentStatus | undefined;
  readonly projectExists: boolean;
  readonly canRead: boolean;
}): AssistantProjectStatus {
  if (!input.catalogReady) return "loading";
  if (!input.environmentStatus) return "missing";
  if (input.environmentStatus === "loading") return "loading";
  if (input.environmentStatus === "denied") return "denied";
  if (input.environmentStatus === "offline") return "offline";
  if (!input.projectExists) return "missing";
  if (!input.canRead) return "unsupported";
  return "ready";
}
