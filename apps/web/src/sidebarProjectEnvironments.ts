import { environmentScopedKey } from "@t3tools/client-runtime/state/environment-grouping";
import { repositoryGroupingKeyOf, type EnvironmentId } from "@t3tools/contracts";
import type { SidebarProjectSnapshot } from "./sidebarProjectGrouping";
import type { Project } from "./types";

export const ENVIRONMENT_PROJECT_SCOPE_PREFIX = "environment-project:";

export function scopedProjectGroups(
  source: readonly Project[],
  buildGroups: (projects: readonly Project[]) => SidebarProjectSnapshot[],
) {
  const projectsByEnvironment = new Map<EnvironmentId, Project[]>();
  for (const project of source) {
    const members = projectsByEnvironment.get(project.environmentId);
    if (members) members.push(project);
    else projectsByEnvironment.set(project.environmentId, [project]);
  }
  return [...projectsByEnvironment].flatMap(([environmentId, members]) =>
    buildGroups(members).map((group) => ({
      ...group,
      projectKey:
        ENVIRONMENT_PROJECT_SCOPE_PREFIX + environmentScopedKey(environmentId, group.projectKey),
    })),
  );
}

export function repositoriesInMultipleEnvironments(
  projects: ReadonlyArray<Pick<Project, "environmentId" | "repositoryIdentity">>,
): ReadonlySet<string> {
  const firstEnvironmentByRepository = new Map<string, EnvironmentId>();
  const sharedRepositories = new Set<string>();
  for (const { repositoryIdentity, environmentId } of projects) {
    if (!repositoryIdentity) continue;
    const key = repositoryGroupingKeyOf(repositoryIdentity);
    const firstEnvironmentId = firstEnvironmentByRepository.get(key);
    if (firstEnvironmentId === undefined) firstEnvironmentByRepository.set(key, environmentId);
    else if (firstEnvironmentId !== environmentId) sharedRepositories.add(key);
  }
  return sharedRepositories;
}
