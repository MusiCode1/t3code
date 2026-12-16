import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isListedSettledThread,
  settledShelfFrontier,
  sortOlderSettledScopes,
  unloadedOlderSettledCount,
  wantedOlderSettledPages,
  type OlderSettled,
  type OlderSettledScope,
  type OlderSettledShelfEnvironment,
} from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { useEffect, useId, useMemo, useState } from "react";

import { appAtomRegistry } from "./atom-registry";
import { environmentShell } from "./shell";
import { olderSettledThreads, threadFamilies } from "./threads";

const NO_PAGES: ReadonlyMap<EnvironmentId, number> = new Map();
const NO_OLDER_SETTLED: Atom.Atom<OlderSettled | null> = Atom.make(null);

/**
 * The Settled shelf for one scope when shells leave older settled threads out: which rows it may
 * list, how many threads it holds in all, and the pages read below each environment's cut, whose
 * rows merge into the thread list. `useOlderSettledShelfGrowth` reads the next pages.
 */
export function useOlderSettledShelf(input: {
  readonly scopes: ReadonlyArray<OlderSettledScope>;
  /** A collapsed shelf mounts no pages, so a reconnect reads none; expanding restores them. */
  readonly expanded: boolean;
  /** Rows the shelf shows; pages are read until it lists that many. */
  readonly visibleCount: number;
}) {
  const scopes = useMemo(() => sortOlderSettledScopes(input.scopes), [input.scopes]);
  const scopeKey = JSON.stringify(scopes);
  const [requested, setRequested] = useState({ scopeKey, pages: NO_PAGES });
  const pages = requested.scopeKey === scopeKey && input.expanded ? requested.pages : NO_PAGES;
  const shelfScopes = scopes.map((scope) => ({
    scope,
    pages: pages.get(scope.environmentId) ?? 0,
  }));
  const shelfKey = JSON.stringify(shelfScopes);
  const shelf = useAtomValue(olderSettledThreads.shelfAtom(shelfScopes));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts older settled thread pages into the shared thread registry while the shelf shows them
  useEffect(() => {
    const releases = (JSON.parse(shelfKey) as typeof shelfScopes).flatMap(({ scope, pages }) =>
      pages === 0
        ? []
        : [
            threadFamilies.mountRows(
              appAtomRegistry,
              scope.environmentId,
              olderSettledThreads.rowsKey(scope, pages),
              olderSettledThreads.pageRowsAtom(scope, pages),
            ),
          ],
    );
    return () => {
      for (const release of releases) release();
    };
  }, [shelfKey]);

  const olderOf = (environmentId: EnvironmentId) => shelf.get(environmentId)?.older ?? null;
  const pagesOf = (environmentId: EnvironmentId) => shelf.get(environmentId)?.pages;
  const frontier = settledShelfFrontier([...shelf.values()]);
  const loaded = shelfScopes.filter(({ pages }) => pages > 0);
  return {
    environments: shelf,
    visibleCount: input.expanded ? input.visibleCount : 0,
    pages,
    grow: (next: ReadonlyMap<EnvironmentId, number>) => setRequested({ scopeKey, pages: next }),
    isListed: (thread: EnvironmentThreadShell) => isListedSettledThread(thread.source, frontier),
    /** Older settled threads in scope that are not local; add it to the local Settled rows. */
    unloadedCount: (threads: ReadonlyArray<EnvironmentThreadShell>) =>
      unloadedOlderSettledCount({ olderSettled: olderOf, scopes, threads }),
    loading: loaded.some(({ scope }) => pagesOf(scope.environmentId)?.status === "pending"),
    failed: loaded.some(({ scope }) => pagesOf(scope.environmentId)?.status === "failed"),
    retry: () => {
      for (const { scope, pages } of loaded) {
        olderSettledThreads.retryPages(appAtomRegistry, scope, pages);
      }
    },
  };
}

/**
 * `failed` is `useOlderSettledShelfGrowth`'s result: a failed page that leaves the shelf short was
 * already counted when it was first asked for, so retrying it shows no more.
 */
export function showMoreOlderSettled(
  shelf: { readonly retry: () => void },
  failed: boolean,
  showMore: () => void,
) {
  shelf.retry();
  if (!failed) showMore();
}

/**
 * Reads the next pages while the shelf lists fewer rows than it shows. Returns whether a failed page
 * leaves it short, so only Retry can show more; other environments' loaded rows still reveal.
 */
export function useOlderSettledShelfGrowth(
  shelf: ReturnType<typeof useOlderSettledShelf>,
  listedSettledThreads: ReadonlyArray<EnvironmentThreadShell>,
): boolean {
  const wanted = wantedOlderSettledPages({
    requested: shelf.pages,
    environments: shelf.environments,
    listedCount: listedSettledThreads.length,
    visibleCount: shelf.visibleCount,
  });
  const { grow, pages } = shelf;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- requests more shelf pages when the loaded rows list fewer threads than the shelf shows
  useEffect(() => {
    if (wanted !== pages) grow(wanted);
  }, [wanted, pages, grow]);
  return shelf.failed && listedSettledThreads.length < shelf.visibleCount;
}

/**
 * Threads of these projects that this client does not hold (older settled threads), for counts
 * shown outside the shelf, such as a removal confirm.
 */
export function readUnloadedThreadCount(
  members: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly id: ProjectId }>,
  threads: ReadonlyArray<EnvironmentThreadShell>,
): number {
  return unloadedOlderSettledCount({
    olderSettled: (environmentId) =>
      appAtomRegistry.get(olderSettledThreads.olderSettledAtom(environmentId)),
    scopes: [...new Set(members.map((member) => member.environmentId))].map((environmentId) => ({
      environmentId,
      projectIds: members.flatMap((member) =>
        member.environmentId === environmentId ? [member.id] : [],
      ),
    })),
    threads: threads.filter((thread) =>
      members.some(
        (member) => member.environmentId === thread.environmentId && member.id === thread.projectId,
      ),
    ),
  });
}

/** How many older settled threads one project has, loaded or not, kept current for render. */
export function useOlderSettledCount(
  project: { readonly environmentId: EnvironmentId; readonly id: ProjectId } | null,
): number {
  const older = useAtomValue(
    project === null
      ? NO_OLDER_SETTLED
      : olderSettledThreads.olderSettledAtom(project.environmentId),
  );
  return project === null ? 0 : (older?.counts.get(project.id) ?? 0);
}

interface GroupedShelfScope {
  readonly scope: OlderSettledScope;
  readonly expanded: boolean;
  readonly canRead: boolean;
  readonly visibleCount: number;
}

export const groupedSettledScopeKey = (scope: OlderSettledScope) =>
  JSON.stringify([
    scope.environmentId,
    scope.projectIds === null ? null : [...scope.projectIds].sort(),
  ]);

type ShelfReads = OlderSettledShelfEnvironment["pages"]["reads"];
const EMPTY_READS: ShelfReads = [];

type GroupedShelfRequest = GroupedShelfScope & { readonly pages: number };

function createGroupedShelfAtomFamily() {
  // Keep page rows offline, until a fresh authoritative shell invalidates their generation.
  const cachedPages = new Map<
    string,
    { readonly generation: number; readonly reads: ShelfReads }
  >();
  return Atom.family((key: string) => {
    const requests = JSON.parse(key) as ReadonlyArray<GroupedShelfRequest>;
    return Atom.make((get) =>
      requests.map(({ scope, canRead, expanded, pages }) => {
        const scopeKey = groupedSettledScopeKey(scope);
        const shell = get(environmentShell.stateValueAtom(scope.environmentId));
        const cached = cachedPages.get(scopeKey);
        const previous =
          shell.generation === 0 || cached?.generation === shell.generation
            ? cached?.reads
            : undefined;
        if (cached !== undefined && previous === undefined) cachedPages.delete(scopeKey);
        if (canRead) {
          const value = get(olderSettledThreads.shelfAtom([{ scope, pages }])).get(
            scope.environmentId,
          );
          if (value) {
            const reads =
              (shell.generation !== 0 && value.pages.status === "ready") ||
              value.pages.reads.length > (previous?.length ?? 0)
                ? value.pages.reads
                : (previous ?? EMPTY_READS);
            if (reads !== previous && reads.length > 0) {
              cachedPages.set(scopeKey, { generation: shell.generation, reads });
            } else if (reads.length === 0) {
              cachedPages.delete(scopeKey);
            }
            return { scope, value, reads };
          }
        }
        const cut = Option.getOrNull(shell.snapshot)?.olderSettled;
        const older =
          cut === undefined
            ? null
            : {
                before: cut.before,
                beforeMs: Date.parse(cut.before),
                counts: new Map(cut.counts.map(({ projectId, count }) => [projectId, count])),
              };
        return {
          scope,
          value: { older, pages: { reads: EMPTY_READS, frontier: null, status: "ready" as const } },
          reads: expanded ? (previous ?? EMPTY_READS) : EMPTY_READS,
        };
      }),
    );
  });
}

export function useGroupedOlderSettledShelves(scopes: ReadonlyArray<GroupedShelfScope>) {
  const instanceId = useId();
  const [shelfAtomFor] = useState(createGroupedShelfAtomFamily);
  const [requested, setRequested] = useState<ReadonlyMap<string, number>>(() => new Map());
  const requests = useMemo(
    () =>
      scopes.map((scope) => ({
        ...scope,
        pages: requested.get(groupedSettledScopeKey(scope.scope)) ?? 0,
      })),
    [scopes, requested],
  );
  const readKey = JSON.stringify(
    requests.map(({ scope, expanded, canRead, pages }) => ({
      scope,
      expanded,
      canRead,
      pages,
    })),
  );
  const shelfAtom = shelfAtomFor(readKey);
  const shelves = useAtomValue(shelfAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the loaded page families so shell deltas and removals also apply to them
  useEffect(() => {
    const releases = (JSON.parse(readKey) as ReadonlyArray<GroupedShelfRequest>)
      .filter(({ expanded, pages }) => expanded && pages > 0)
      .map(({ scope }) =>
        threadFamilies.mountRows(
          appAtomRegistry,
          scope.environmentId,
          `grouped-older-settled:${instanceId}:${readKey}`,
          Atom.map(
            shelfAtom,
            (entries) =>
              entries.find((entry) => entry.scope.environmentId === scope.environmentId)?.reads ??
              EMPTY_READS,
          ),
        ),
      );
    return () => {
      for (const release of releases) release();
    };
  }, [instanceId, readKey, shelfAtom]);

  return {
    requests,
    shelves,
    requestPages: (next: ReadonlyMap<string, number>) =>
      setRequested((current) => new Map([...current, ...next])),
  };
}

export function useGroupedOlderSettledShelfGrowth(
  controller: ReturnType<typeof useGroupedOlderSettledShelves>,
  listedCounts: ReadonlyMap<EnvironmentId, number>,
) {
  const { requests, shelves, requestPages } = controller;
  const next = new Map<string, number>();
  for (const { scope, canRead, pages, visibleCount } of requests) {
    if (!canRead) continue;
    const { environmentId } = scope;
    const value = shelves.find((entry) => entry.scope.environmentId === environmentId)?.value;
    if (value === undefined) continue;
    const requested = new Map([[environmentId, pages]]);
    const wanted = wantedOlderSettledPages({
      requested,
      environments: new Map([[environmentId, value]]),
      listedCount: listedCounts.get(environmentId) ?? 0,
      visibleCount,
    });
    if (wanted !== requested) next.set(groupedSettledScopeKey(scope), wanted.get(environmentId)!);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- advances only the connected, open scopes with a visible page deficit
  useEffect(() => {
    if (next.size > 0) requestPages(next);
  }, [next, requestPages]);
}

export function groupedOlderSettledPresentation(
  shelf: ReturnType<typeof useGroupedOlderSettledShelves>["shelves"][number] | undefined,
  request: GroupedShelfRequest | undefined,
  threads: ReadonlyArray<EnvironmentThreadShell>,
) {
  const frontier = shelf === undefined ? null : settledShelfFrontier([shelf.value]);
  const failed =
    request?.canRead === true && request.pages > 0 && shelf?.value.pages.status === "failed";
  return {
    isListedSettled: (thread: EnvironmentThreadShell) =>
      isListedSettledThread(thread.source, frontier),
    unloadedSettledCount:
      shelf === undefined
        ? 0
        : unloadedOlderSettledCount({
            olderSettled: () => shelf.value.older,
            scopes: [shelf.scope],
            threads,
          }),
    loading:
      request?.canRead === true && request.pages > 0 && shelf?.value.pages.status === "pending",
    failed,
    retry: () => {
      if (failed) olderSettledThreads.retryPages(appAtomRegistry, request.scope, request.pages);
    },
  };
}
