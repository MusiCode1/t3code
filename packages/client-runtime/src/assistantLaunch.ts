export type ExternalMode = "record" | "live";

export function externalMode(mode: unknown, enabled: boolean, preferred: ExternalMode = "record") {
  if (!enabled) return null;
  if (mode === "default") return preferred;
  return mode === "record" || mode === "live" ? mode : null;
}

export function assistantStartsFresh(
  preference: "recent" | "new" | "caller" | undefined,
  requested: boolean,
  locked: boolean,
) {
  return locked || preference === "new" || (preference === "caller" && requested);
}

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
  readonly latestRun?: unknown;
  readonly itemCount?: number;
  readonly runtime?: unknown;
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
    !thread.latestRun &&
    !thread.runtime &&
    !thread.itemCount &&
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
  readonly newThread?: boolean;
  readonly reuseEmpty?: (thread: T) => boolean;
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
  if (!input.newThread && bestRecent) {
    return { kind: "existing", thread: bestRecent.thread, reason: "recent" };
  }

  let bestEmpty: { readonly thread: T; readonly atMs: number } | null = null;
  for (const thread of eligible) {
    if (!isUnusedAssistantThread(thread) || input.reuseEmpty?.(thread) === false) continue;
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
