import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isListedSettledThread,
  settledShelfFrontier,
  sortOlderSettledScopes,
  unloadedOlderSettledCount,
  wantedOlderSettledPages,
  type OlderSettledScope,
} from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import * as Option from "effect/Option";
import { useEffect, useState } from "react";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentSummaries } from "./presentation";
import { olderSettledThreads, threadFamilies } from "./threads";

const NO_PAGES: ReadonlyMap<EnvironmentId, number> = new Map();

type PageRequest = { readonly scope: OlderSettledScope; readonly pages: number };
type ShelfInput = {
  readonly id: EnvironmentId | null;
  readonly scopes: readonly OlderSettledScope[];
  readonly expanded: boolean;
  readonly visibleCount: number;
};

const shelfRowsAtom = Atom.family((key: string) => {
  const { scope, pages } = JSON.parse(key) as PageRequest;
  const liveRows = olderSettledThreads.pageRowsAtom(scope, pages);
  return Atom.make((get): Atom.Type<typeof liveRows> => {
    const connected = get(environmentSummaries.connectedEnvironmentIdsAtom).includes(
      scope.environmentId,
    );
    // Keep the mounted pages when the shell switches back to its cached snapshot on disconnect.
    return connected
      ? get(liveRows)
      : (Option.getOrUndefined(get.self<Atom.Type<typeof liveRows>>()) ?? []);
  });
});

const retainableShelfAtom = Atom.family((key: string) => {
  const requests = JSON.parse(key) as PageRequest[];
  return Atom.make(
    (get) =>
      new Map(
        requests.map(({ scope, pages }) => {
          const connected = get(environmentSummaries.connectedEnvironmentIdsAtom).includes(
            scope.environmentId,
          );
          return [
            scope.environmentId,
            {
              older: get(olderSettledThreads.olderSettledAtom(scope.environmentId)),
              pages: get(olderSettledThreads.pagesAtom(scope, connected ? pages : 0)),
              connected,
            },
          ] as const;
        }),
      ),
  );
});

/** Mounts pages for the open shelves. Each shelf derives its frontier from its own environments. */
export function useOlderSettledShelves(inputs: readonly ShelfInput[]) {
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
    })),
  );
  const data = useAtomValue(retainableShelfAtom(JSON.stringify(requests)));
  const mountedKey = JSON.stringify(requests.filter(({ pages }) => pages > 0));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leases page rows in the thread registry for open shelves
  useEffect(() => {
    const releases = (JSON.parse(mountedKey) as PageRequest[]).map((request) =>
      threadFamilies.mountRows(
        appAtomRegistry,
        request.scope.environmentId,
        olderSettledThreads.rowsKey(request.scope, request.pages),
        shelfRowsAtom(JSON.stringify(request)),
      ),
    );
    return () => {
      for (const release of releases) release();
    };
  }, [mountedKey]);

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
              scopes: shelf.scopes,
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
