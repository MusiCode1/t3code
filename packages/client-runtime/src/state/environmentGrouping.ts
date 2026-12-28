import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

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
