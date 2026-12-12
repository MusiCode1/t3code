import { environmentScopedKey } from "@t3tools/client-runtime/state/environment-grouping";
import type { EnvironmentId } from "@t3tools/contracts";
import type { Project } from "../types";
import { useMessages } from "gt-react";

import { orderItemsByPreferredIds, sortSidebarV2ProjectGroups } from "../components/Sidebar.logic";
import {
  getProjectOrderKey,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { buildSidebarProjectSnapshots } from "../sidebarProjectGrouping";
import { useEnvironmentIdentities, usePrimaryEnvironmentId } from "../state/environments";
import { useDelegatedUnderParent, useProjects, useQuietThreadShells } from "../state/entities";
import { legacyProjectCwdPreferenceKey, useUiStateStore } from "../uiStateStore";
import { useClientSettings } from "./useSettings";

export const ENVIRONMENT_PROJECT_SCOPE_PREFIX = "environment-project:";

export function useSidebarProjectGroups() {
  return useSidebarProjectGroupLists(false).mixed;
}

export function useSidebarProjectGroupLists(includeScoped: boolean) {
  const projects = useProjects();
  // Activity order lags a running thread's streaming ticks until its next
  // real change; reading every tick re-rendered the whole sidebar with it.
  const threads = useQuietThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const projectOrder = useUiStateStore((store) => store.projectOrder);
  const sortOrder = useClientSettings((s) => s.sidebarProjectSortOrder);
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const environments = useEnvironmentIdentities();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const resolve = useMessages();
  const orderedProjects = orderItemsByPreferredIds({
    items: projects,
    preferredIds: projectOrder,
    getId: getProjectOrderKey,
    getPreferenceIds: (project) => [
      getProjectOrderKey(project),
      legacyProjectCwdPreferenceKey(project.workspaceRoot),
    ],
  });
  const labels = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  const source = sortOrder === "manual" ? orderedProjects : projects;
  const buildGroups = (projects: readonly Project[]) =>
    buildSidebarProjectSnapshots(
      {
        projects,
        groupScratchProjects: true,
        settings: groupingSettings,
        primaryEnvironmentId,
        resolveEnvironmentLabel: (environmentId) => labels.get(environmentId) ?? null,
      },
      resolve,
    );
  const mixed = sortSidebarV2ProjectGroups(
    buildGroups(source),
    threads,
    sortOrder,
    delegatedUnderParent,
  );
  const projectsByEnvironment = new Map<EnvironmentId, Project[]>();
  if (includeScoped) {
    for (const project of source) {
      const members = projectsByEnvironment.get(project.environmentId);
      if (members) members.push(project);
      else projectsByEnvironment.set(project.environmentId, [project]);
    }
  }
  const scoped = sortSidebarV2ProjectGroups(
    [...projectsByEnvironment].flatMap(([environmentId, members]) =>
      buildGroups(members).map((group) => ({
        ...group,
        projectKey:
          ENVIRONMENT_PROJECT_SCOPE_PREFIX + environmentScopedKey(environmentId, group.projectKey),
      })),
    ),
    threads,
    sortOrder,
    delegatedUnderParent,
  );
  return { mixed, scoped };
}
