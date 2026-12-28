import { useAtomValue } from "@effect/atom-react";
import {
  retainedOlderSettledReads,
  shouldReplaceOlderSettledReads,
} from "@t3tools/client-runtime/state/environment-grouping";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isListedSettledThread,
  settledShelfFrontier,
  unloadedOlderSettledCount,
  wantedOlderSettledPages,
  type OlderSettledScope,
  type OlderSettledShelfEnvironment,
} from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useId, useMemo, useState } from "react";

import { appAtomRegistry } from "./atom-registry";
import { environmentShell } from "./shell";
import { olderSettledThreads, threadFamilies } from "./threads";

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
        const previous = retainedOlderSettledReads(shell.generation, cached);
        if (cached !== undefined && previous === undefined) cachedPages.delete(scopeKey);
        if (canRead) {
          const value = get(olderSettledThreads.shelfAtom([{ scope, pages }])).get(
            scope.environmentId,
          );
          if (value) {
            const reads = shouldReplaceOlderSettledReads(shell.generation, value.pages, previous)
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
