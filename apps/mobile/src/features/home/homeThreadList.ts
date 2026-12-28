import * as HomeProjectScopes from "@t3tools/client-runtime/state/home-project-scopes";
import { environmentScopedKey } from "@t3tools/client-runtime/state/environment-grouping";
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import { msg, mSource } from "gt-react-native";
import type { HomeListFilterMenuEnvironment } from "./home-list-filter-menu";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import type { MessageResolver } from "../../i18n/messages";

const {
  buildHomeProjectScopes: buildScopes,
  findHomeProjectScope,
  resolveHomeProjectFilterScope,
  sortHomeProjectScopes: sortScopes,
} = HomeProjectScopes;

export {
  buildHomeProjectScopes,
  findHomeProjectScope,
  homeProjectDisplayNamesByKey,
  homeProjectIconFallbacksByKey,
  sortHomeProjectScopes,
  type HomeProjectScope,
  type HomeProjectSortOrder,
} from "@t3tools/client-runtime/state/home-project-scopes";

export function buildHomeProjectFilterModel(
  input: Parameters<typeof buildScopes>[0] & {
    readonly threads: ReadonlyArray<EnvironmentThreadShell>;
    readonly grouped: boolean;
    readonly environments: ReadonlyArray<
      Pick<HomeListFilterMenuEnvironment, "environmentId" | "label">
    >;
    readonly selectedProjectKey: string | null;
  },
  resolve: MessageResolver = mSource,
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
        ? resolve(
            msg`${{ project: `\u2068${scope.title}\u2069` }} · ${{ environment: `\u2068${environment.label}\u2069` }}`,
          )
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
