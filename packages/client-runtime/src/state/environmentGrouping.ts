import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { scopeThreadRef, scopedThreadKey } from "../environment/scoped.ts";
import {
  buildHomeProjectScopes as buildScopes,
  findHomeProjectScope,
  resolveHomeProjectFilterScope,
  sortHomeProjectScopes as sortScopes,
} from "./homeProjectScopes.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import type { OlderSettledShelfEnvironment } from "./olderSettledThreads.ts";
import { pickableProjectGroups } from "./projectGrouping.ts";
import { resolveThreadListStatus, type ThreadListStatusInput } from "./threadStatus.ts";

export interface EnvironmentGroupingEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly enabled: boolean;
  readonly unsupportedReason?: string;
  readonly isConnected: boolean;
}

export interface EnvironmentThreadSection<Thread> {
  readonly environment: EnvironmentGroupingEnvironment;
  readonly collapsed: boolean;
  readonly threads: ReadonlyArray<Thread>;
}

export type EnvironmentGrouping<Thread> =
  | { readonly kind: "ungrouped" }
  | {
      readonly kind: "grouped";
      readonly sections: ReadonlyArray<EnvironmentThreadSection<Thread>>;
    };

export function orderEnvironmentsForGrouping(
  environments: ReadonlyArray<EnvironmentGroupingEnvironment>,
  environmentOrder: ReadonlyArray<EnvironmentId>,
): ReadonlyArray<EnvironmentGroupingEnvironment> {
  const remaining = new Map<EnvironmentId, EnvironmentGroupingEnvironment>();
  for (const environment of environments) {
    const { environmentId, enabled, unsupportedReason } = environment;
    if (enabled && unsupportedReason === undefined && !remaining.has(environmentId)) {
      remaining.set(environmentId, environment);
    }
  }

  const ordered: EnvironmentGroupingEnvironment[] = [];
  for (const environmentId of environmentOrder) {
    const environment = remaining.get(environmentId);
    if (environment !== undefined) {
      ordered.push(environment);
      remaining.delete(environmentId);
    }
  }
  return ordered.concat([...remaining.values()]);
}

export function moveEnvironmentInGroupingOrder(input: {
  readonly environments: ReadonlyArray<EnvironmentGroupingEnvironment>;
  readonly environmentOrder: ReadonlyArray<EnvironmentId>;
  readonly environmentId: EnvironmentId;
  readonly direction: "up" | "down";
}): ReadonlyArray<EnvironmentId> | null {
  const order = orderEnvironmentsForGrouping(input.environments, input.environmentOrder).map(
    (environment) => environment.environmentId,
  );
  const index = order.indexOf(input.environmentId);
  const nextIndex = index + (input.direction === "up" ? -1 : 1);
  if (index === -1 || nextIndex < 0 || nextIndex >= order.length) return null;

  order.splice(index, 1);
  order.splice(nextIndex, 0, input.environmentId);
  return order;
}

export function buildEnvironmentThreadSections<
  Thread extends { readonly environmentId: EnvironmentId },
>(input: {
  readonly enabled: boolean;
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly environments: ReadonlyArray<EnvironmentGroupingEnvironment>;
  readonly environmentOrder: ReadonlyArray<EnvironmentId>;
  readonly collapsedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly threads: ReadonlyArray<Thread>;
}): EnvironmentGrouping<Thread> {
  if (!input.enabled || input.selectedEnvironmentId !== null) return { kind: "ungrouped" };
  const environments = orderEnvironmentsForGrouping(input.environments, input.environmentOrder);
  if (environments.length < 2) return { kind: "ungrouped" };

  const sections = environments.map((environment) => ({
    environment,
    collapsed: input.collapsedEnvironmentIds.has(environment.environmentId),
    threads: [] as Thread[],
  }));
  const sectionByEnvironment = new Map(
    sections.map((section) => [section.environment.environmentId, section]),
  );
  for (const thread of input.threads) {
    sectionByEnvironment.get(thread.environmentId)?.threads.push(thread);
  }

  return { kind: "grouped", sections };
}

export function environmentScopedKey(environmentId: EnvironmentId, key: string): string {
  return JSON.stringify([environmentId, key]);
}

type ShelfPages = OlderSettledShelfEnvironment["pages"];
type ShelfReads = ShelfPages["reads"];

export function retainedOlderSettledReads(
  generation: number,
  cached: { readonly generation: number; readonly reads: ShelfReads } | undefined,
): ShelfReads | undefined {
  return generation === 0 || cached?.generation === generation ? cached?.reads : undefined;
}

export function shouldReplaceOlderSettledReads(
  generation: number,
  pages: ShelfPages,
  previous: ShelfReads | undefined,
): boolean {
  return (
    (generation !== 0 && pages.status === "ready") || pages.reads.length > (previous?.length ?? 0)
  );
}

export function activeThreadsWhenCollapsed<
  T extends Pick<
    EnvironmentThreadShell,
    "environmentId" | "id" | "hasActionableProposedPlan" | "interactionMode"
  > &
    ThreadListStatusInput,
>(threads: readonly T[], selectedThreadKey: string | null): readonly T[] {
  return threads.filter((thread) => {
    if (scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === selectedThreadKey) {
      return true;
    }
    const status = resolveThreadListStatus(thread);
    return (
      status === "approval" ||
      status === "input" ||
      (thread.interactionMode === "plan" && thread.hasActionableProposedPlan === true)
    );
  });
}

export function deriveHomeProjectFilterModel(
  input: Parameters<typeof buildScopes>[0] & {
    readonly threads: ReadonlyArray<EnvironmentThreadShell>;
    readonly grouped: boolean;
    readonly environments: ReadonlyArray<{
      readonly environmentId: EnvironmentId;
      readonly label: string;
    }>;
    readonly selectedProjectKey: string | null;
  },
  resolve: NonNullable<Parameters<typeof buildScopes>[1]>,
  formatScopedTitle: (project: string, environment: string) => string,
) {
  const fallbackScopes = buildScopes(input, resolve);
  const localScopes =
    input.grouped || input.selectedProjectKey?.startsWith("[")
      ? input.environments
          .filter(
            (environment) =>
              input.environmentId === null || input.environmentId === environment.environmentId,
          )
          .flatMap((environment) =>
            buildScopes({ ...input, environmentId: environment.environmentId }, resolve).map(
              (scope) => ({ scope, environment }),
            ),
          )
      : [];
  const environmentsByProject = new Map<string, Set<EnvironmentId>>();
  for (const { scope, environment } of localScopes) {
    const ids = environmentsByProject.get(scope.key) ?? new Set();
    ids.add(environment.environmentId);
    environmentsByProject.set(scope.key, ids);
  }
  const scoped = localScopes.map(({ scope, environment }) => ({
    ...scope,
    key: environmentScopedKey(environment.environmentId, scope.key),
    title:
      (environmentsByProject.get(scope.key)?.size ?? 0) > 1
        ? formatScopedTitle(scope.title, environment.label)
        : scope.title,
  }));

  const scopes = input.grouped ? scoped : fallbackScopes;
  const legacySelection =
    resolveHomeProjectFilterScope(fallbackScopes, input.projects, input) ??
    findHomeProjectScope(pickableProjectGroups(fallbackScopes), input.selectedProjectKey);
  const selected =
    pickableProjectGroups(scoped).find((scope) => scope.key === input.selectedProjectKey) ??
    legacySelection;
  const ordered = pickableProjectGroups(
    sortScopes({
      scopes,
      threads: input.threads,
      pendingTasks: [],
      projectSortOrder: "updated_at",
    }),
  );
  const options = ordered.map((scope) => ({ key: scope.key, label: scope.title }));
  if (selected !== null && !options.some((option) => option.key === selected.key)) {
    options.unshift({ key: selected.key, label: selected.title });
  }
  return { scopes, selected, options };
}

export interface ActiveThreadShelf {
  readonly headerIndex: number;
  readonly count: number;
  readonly expanded: boolean;
  readonly environmentId?: EnvironmentId;
}

export function buildActiveThreadShelfRows(
  shelf: ActiveThreadShelf | undefined,
  disabled: boolean,
) {
  return shelf === undefined
    ? []
    : [
        {
          type: "list-active-shelf" as const,
          key: "list-active-shelf",
          count: shelf.count,
          expanded: shelf.expanded,
          disabled,
          ...(shelf.environmentId === undefined ? {} : { environmentId: shelf.environmentId }),
        },
      ];
}
