import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isListedSettledThread,
  settledShelfFrontier,
  sortOlderSettledScopes,
  unloadedOlderSettledCount,
  wantedOlderSettledPages,
  type OlderSettledScope,
  type OlderSettledShelfEnvironment,
} from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useState } from "react";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { olderSettledThreads, threadFamilies } from "./threads";
import * as Atom from "effect/reactivity/Atom";
import { environmentSummaries } from "./presentation";
import { environmentShell } from "./shell";

const NO_PAGES: ReadonlyMap<EnvironmentId, number> = new Map();

type PageRequest = {
  readonly scope: OlderSettledScope;
  readonly pages: number;
  readonly expanded: boolean;
  readonly canFetch: boolean;
};
type ShelfInput = {
  readonly id: EnvironmentId | null;
  readonly scopes: readonly OlderSettledScope[];
  readonly expanded: boolean;
  readonly canFetch: boolean;
  readonly visibleCount: number;
};
type ShelfReads = OlderSettledShelfEnvironment["pages"]["reads"];
const NO_ROWS: ShelfReads = [];

function createRetainableShelfAtom() {
  // Rows outlive the page subscriptions released by collapse, search, or disconnect.
  const cachedPages = new Map<
    string,
    { readonly generation: number; readonly reads: ShelfReads }
  >();
  return Atom.family((key: string) => {
    const requests = JSON.parse(key) as PageRequest[];
    return Atom.make((get) => {
      const connectedIds = new Set(get(environmentSummaries.connectedEnvironmentIdsAtom));
      return new Map(
        requests.map(({ scope, pages, canFetch }) => {
          const { environmentId } = scope;
          const connected = connectedIds.has(environmentId);
          const generation = get(environmentShell.stateValueAtom(environmentId)).generation;
          const scopeKey = JSON.stringify(scope);
          const cached = cachedPages.get(scopeKey);
          const previous =
            generation === 0 || cached?.generation === generation ? cached?.reads : undefined;
          if (cached && !previous) cachedPages.delete(scopeKey);
          const fetching = connected && canFetch && pages > 0;
          const result = get(olderSettledThreads.pagesAtom(scope, fetching ? pages : 0));
          const loaded =
            fetching &&
            generation > 0 &&
            (result.status === "ready" || result.reads.length > (previous?.length ?? 0));
          const reads = loaded ? result.reads : (previous ?? NO_ROWS);
          if (loaded) {
            if (reads.length > 0) cachedPages.set(scopeKey, { generation, reads });
            else cachedPages.delete(scopeKey);
          }
          return [
            environmentId,
            {
              older: get(olderSettledThreads.olderSettledAtom(environmentId)),
              pages: result,
              connected,
              reads,
            },
          ] as const;
        }),
      );
    });
  });
}

/** Mounts pages for the open shelves. Each shelf derives its frontier from its own environments. */
export function useOlderSettledShelves(inputs: readonly ShelfInput[]) {
  const [shelfAtomFor] = useState(createRetainableShelfAtom);
  const [requested, setRequested] = useState<
    ReadonlyMap<string, ReadonlyMap<EnvironmentId, number>>
  >(new Map());
  const shelves = inputs.map((input) => {
    const scopes = sortOlderSettledScopes(input.scopes);
    const key = JSON.stringify([input.id, scopes]);
    return { ...input, scopes, key, pages: requested.get(key) ?? NO_PAGES };
  });
  const requests = shelves.flatMap((shelf) =>
    shelf.scopes.map((scope) => ({
      scope,
      pages: shelf.expanded ? (shelf.pages.get(scope.environmentId) ?? 0) : 0,
      expanded: shelf.expanded,
      canFetch: shelf.canFetch,
    })),
  );
  const shelfAtom = shelfAtomFor(JSON.stringify(requests));
  const data = useAtomValue(shelfAtom);
  const mountedKey = JSON.stringify(
    requests.filter(
      ({ scope, pages, expanded }) =>
        expanded && (pages > 0 || (data.get(scope.environmentId)?.reads.length ?? 0) > 0),
    ),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leases page rows in the thread registry for open shelves
  useEffect(() => {
    const releases = (JSON.parse(mountedKey) as PageRequest[]).map((request) =>
      threadFamilies.mountRows(
        appAtomRegistry,
        request.scope.environmentId,
        olderSettledThreads.rowsKey(request.scope, request.pages),
        Atom.map(
          shelfAtom,
          (entries) => entries.get(request.scope.environmentId)?.reads ?? NO_ROWS,
        ),
      ),
    );
    return () => {
      for (const release of releases) release();
    };
  }, [mountedKey, shelfAtom]);

  const byId = new Map(
    shelves.map((shelf) => {
      const environments = new Map(
        shelf.scopes.flatMap(({ environmentId }) => {
          const value = data.get(environmentId);
          return value?.connected ? [[environmentId, value] as const] : [];
        }),
      );
      const frontier = settledShelfFrontier([...environments.values()]);
      const loaded = shelf.scopes.filter(
        ({ environmentId }) => shelf.expanded && shelf.pages.has(environmentId),
      );
      return [
        shelf.id,
        {
          key: shelf.key,
          scopes: shelf.scopes,
          pages: shelf.pages,
          visibleCount: shelf.expanded ? shelf.visibleCount : 0,
          environments,
          isListed: (thread: EnvironmentThreadShell) =>
            isListedSettledThread(thread.source, frontier),
          unloadedCount: (threads: readonly EnvironmentThreadShell[]) =>
            unloadedOlderSettledCount({
              scopes: shelf.scopes.filter(({ environmentId }) => environments.has(environmentId)),
              olderSettled: (environmentId) => data.get(environmentId)?.older ?? null,
              threads,
            }),
          loading: loaded.some(
            ({ environmentId }) => environments.get(environmentId)?.pages.status === "pending",
          ),
          failed: loaded.some(
            ({ environmentId }) => environments.get(environmentId)?.pages.status === "failed",
          ),
          retry: () => {
            for (const scope of loaded) {
              if (environments.has(scope.environmentId)) {
                olderSettledThreads.retryPages(
                  appAtomRegistry,
                  scope,
                  shelf.pages.get(scope.environmentId)!,
                );
              }
            }
          },
        },
      ] as const;
    }),
  );
  return { byId, setRequested };
}

/** Growth only uses the listed count and frontier of the shelf that requested it. */
export function useOlderSettledShelfGrowth(
  controller: ReturnType<typeof useOlderSettledShelves>,
  listedCounts: ReadonlyMap<EnvironmentId | null, number>,
  enabled: boolean,
) {
  const { byId, setRequested } = controller;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- requests pages to fill each open shelf's visible count
  useEffect(() => {
    if (!enabled) return;
    const growth = [...byId].flatMap(([id, shelf]) => {
      const pages = wantedOlderSettledPages({
        requested: shelf.pages,
        environments: shelf.environments,
        listedCount: listedCounts.get(id) ?? 0,
        visibleCount: shelf.visibleCount,
      });
      return pages === shelf.pages ? [] : [{ key: shelf.key, pages }];
    });
    if (growth.length === 0) return;
    setRequested(
      (current) => new Map([...current, ...growth.map(({ key, pages }) => [key, pages] as const)]),
    );
  }, [byId, enabled, listedCounts, setRequested]);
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
