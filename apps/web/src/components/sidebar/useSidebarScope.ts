import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  pickableProjectGroups,
  type ProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { repositoryGroupingKeyOf, type EnvironmentId } from "@t3tools/contracts";
import { useState, type RefObject } from "react";
import { useSidebarProjectGroupLists } from "../../hooks/useSidebarProjectGroups";
import {
  ENVIRONMENT_PROJECT_SCOPE_PREFIX,
  repositoriesInMultipleEnvironments,
} from "../../sidebarProjectEnvironments";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  projectGroupsSpanEnvironments,
  resolveSidebarProjectScope,
  type SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import { useAllEnvironmentProjectSnapshotsReady } from "../../state/entities";
import { environmentProjects } from "../../state/projects";
import type { Project } from "../../types";
import { useUiStateStore } from "../../uiStateStore";
import { resolveSidebarRouteReveal, type SidebarRouteReveal } from "./routeReveal";
import { useSidebarEnvironments } from "./useSidebarEnvironments";
import { threadShellKey } from "./useSidebarThreads";

export function useSidebarCatalog() {
  const sidebarEnvironments = useSidebarEnvironments();
  const environmentGrouping = sidebarEnvironments.groupThreads([]);
  const groupedByEnvironment = environmentGrouping.kind === "grouped";
  const searchableEnvironmentIds =
    environmentGrouping.kind === "grouped"
      ? new Set(
          environmentGrouping.sections
            .filter((section) => !section.collapsed)
            .map(({ environment }) => environment.environmentId),
        )
      : null;
  const selectedEnvironmentId = sidebarEnvironments.selectedEnvironmentId;
  const persistedProjectScopeKeys = useUiStateStore((store) => store.sidebarProjectScopeKeys);
  const useScopedGroups = groupedByEnvironment || selectedEnvironmentId !== null;

  const { mixed, scoped } = useSidebarProjectGroupLists(
    useScopedGroups ||
      persistedProjectScopeKeys.some((key) => key.startsWith(ENVIRONMENT_PROJECT_SCOPE_PREFIX)),
  );

  return {
    sidebarEnvironments,
    environmentGrouping,
    searchableEnvironmentIds,
    searchableThreadsInScope: (threads: readonly EnvironmentThreadShell[]) =>
      searchableEnvironmentIds === null
        ? threads
        : threads.filter((thread) => searchableEnvironmentIds.has(thread.environmentId)),
    selectedEnvironmentId,
    useScopedGroups,
    persistedProjectScopeKeys,
    projectGroups: useScopedGroups ? scoped : mixed,
    mixedProjectGroups: mixed,
    scopedEnvironmentProjectGroups: scoped,
  };
}

type RouteScope = {
  routeKey: string;
  environmentId: EnvironmentId | null;
  widenProjects: boolean;
};

function resolveRouteScope(input: {
  temporaryScope: RouteScope | null;
  routeRevealKey: string | null;
  routeEnvironmentId: EnvironmentId | null;
  pendingKey: string | null;
  revealWidensScope: boolean;
  isSearchingThreads: boolean;
  catalog: ReturnType<typeof useSidebarCatalog>;
}) {
  const {
    temporaryScope,
    routeRevealKey,
    routeEnvironmentId,
    pendingKey,
    revealWidensScope,
    isSearchingThreads,
  } = input;
  const { selectedEnvironmentId, sidebarEnvironments } = input.catalog;
  const revealEnvironmentId =
    selectedEnvironmentId !== null &&
    routeEnvironmentId !== selectedEnvironmentId &&
    sidebarEnvironments.orderedEnvironments.some(
      (environment) => environment.environmentId === routeEnvironmentId,
    )
      ? routeEnvironmentId
      : null;
  const routeScope = temporaryScope?.routeKey === routeRevealKey ? temporaryScope : null;
  if (
    !isSearchingThreads &&
    routeRevealKey !== null &&
    pendingKey === routeRevealKey &&
    (revealEnvironmentId !== null || revealWidensScope) &&
    (routeScope === null ||
      routeScope.environmentId !== revealEnvironmentId ||
      routeScope.widenProjects !== revealWidensScope)
  ) {
    return {
      routeKey: routeRevealKey,
      environmentId: revealEnvironmentId,
      widenProjects: revealWidensScope,
    };
  }
  // Settings can temporarily leave the route without a key.
  return routeRevealKey === null ? temporaryScope : routeScope;
}

function scrollSidebarToTop(content: HTMLElement | null) {
  content?.closest("[data-slot=scroll-area-viewport]")?.scrollTo({ top: 0 });
}

export function useSidebarScope(input: {
  catalog: ReturnType<typeof useSidebarCatalog>;
  projects: readonly Project[];
  environmentLabelById: ReadonlyMap<EnvironmentId, string>;
  projectGroupingSettings: ProjectGroupingSettings;
  routeReveal: SidebarRouteReveal;
  routeRevealKey: string | null;
  routeRowThreadKey: string | null;
  routeKeyInPlace: boolean;
  draftEnvironmentId: EnvironmentId | null;
  threads: readonly EnvironmentThreadShell[];
  listedThreads: readonly EnvironmentThreadShell[];
  delegatedUnderParent: ReadonlySet<string>;
  isSearchingThreads: boolean;
  boringSidebarEnabled: boolean;
  clearSelection: () => void;
  sidebarContentRef: RefObject<HTMLElement | null>;
}) {
  const {
    catalog,
    projects,
    environmentLabelById,
    projectGroupingSettings,
    routeReveal,
    routeRevealKey,
    routeRowThreadKey,
    routeKeyInPlace,
    threads,
    delegatedUnderParent,
    isSearchingThreads,
    clearSelection,
    sidebarContentRef,
  } = input;
  const {
    sidebarEnvironments,
    selectedEnvironmentId,
    useScopedGroups,
    projectGroups,
    searchableEnvironmentIds,
    persistedProjectScopeKeys,
    mixedProjectGroups,
    scopedEnvironmentProjectGroups,
  } = catalog;
  const { connectedEnvironmentIds } = sidebarEnvironments;
  const setPersistedProjectScopeKeys = useUiStateStore((store) => store.setSidebarProjectScopeKeys);
  const allProjectSnapshotsReady = useAllEnvironmentProjectSnapshotsReady();
  const allProjectConfigsReady = useAtomValue(environmentProjects.projectConfigsReadyAtom);

  const [temporaryScope, setTemporaryScope] = useState<RouteScope | null>(null);
  // A selection made under one scope can hold threads the next scope hides.
  // The viewport outlives the scope and does not anchor, so a new list starts at the top.
  const setProjectScopeKeys = useStableCallback((keys: readonly string[]) => {
    setTemporaryScope(null);
    clearSelection();
    setPersistedProjectScopeKeys(keys);
    scrollSidebarToTop(sidebarContentRef.current);
  });
  const selectEnvironment = useStableCallback((environmentId: EnvironmentId | null) => {
    setTemporaryScope(null);
    clearSelection();
    sidebarEnvironments.selectEnvironment(environmentId);
    scrollSidebarToTop(sidebarContentRef.current);
  });
  // A scope whose project is gone reads as all projects once every snapshot has
  // loaded. The stored keys are left alone, so the scope returns with its project.
  // An archived project's scope reads as all projects, matching the menu.
  const {
    projectScopeKeys: chosenProjectScopeKeys,
    projectGroups: chosenProjectGroups,
    scopedProjectKeys: chosenScopeProjectKeys,
  } = resolveSidebarProjectScope({
    groups: [...mixedProjectGroups, ...scopedEnvironmentProjectGroups],
    keys: persistedProjectScopeKeys,
    settings: projectGroupingSettings,
    canClearMissingScope: allProjectSnapshotsReady && allProjectConfigsReady,
  });
  // History, the palette and links can open a thread the scope hides or the list
  // scrolled away; a remount starts at the top, so each mount scrolls to the open
  // thread once. Render decides the widening, so the first frame of the new route
  // already lists the row; the active row's ref callback scrolls to it.
  const { widensScope: revealWidensScope, pendingKey } = resolveSidebarRouteReveal({
    reveal: routeReveal,
    routeKey: routeRevealKey,
    routeKeyInPlace,
    isSearching: isSearchingThreads,
    scopedProjectKeys: chosenScopeProjectKeys,
    delegatedUnderParent,
    // An unsent draft's key names no thread, so it never scans the list.
    findThread: (key) =>
      key === routeRowThreadKey
        ? threads.find((candidate) => threadShellKey(candidate) === key)
        : undefined,
  });

  const nextScope = resolveRouteScope({
    temporaryScope,
    routeRevealKey,
    pendingKey,
    revealWidensScope,
    isSearchingThreads,
    catalog,
    routeEnvironmentId:
      routeRowThreadKey === null
        ? input.draftEnvironmentId
        : (parseScopedThreadKey(routeRowThreadKey)?.environmentId ?? null),
  });
  if (nextScope !== temporaryScope) setTemporaryScope(nextScope);
  const visibleRouteScope =
    isSearchingThreads || nextScope?.routeKey !== routeRevealKey ? null : nextScope;
  const visibleEnvironmentId = visibleRouteScope?.environmentId ?? selectedEnvironmentId;
  const scopedProjectKeys = visibleRouteScope?.widenProjects ? null : chosenScopeProjectKeys;
  const eligibleProjectGroups =
    visibleEnvironmentId === null
      ? projectGroups
      : projectGroups.filter((group) => group.environmentId === visibleEnvironmentId);
  const scopeGroups = pickableProjectGroups(eligibleProjectGroups);
  const projectScopeKeys = useScopedGroups
    ? scopeGroups
        .filter(
          (group) =>
            scopedProjectKeys !== null &&
            group.memberProjectRefs.every((project) =>
              scopedProjectKeys.has(`${project.environmentId}:${project.projectId}`),
            ),
        )
        .map((group) => group.projectKey)
    : visibleRouteScope?.widenProjects
      ? []
      : chosenProjectScopeKeys;
  const toggleProjectScopeKey = useStableCallback((key: string) =>
    setProjectScopeKeys(
      projectScopeKeys.includes(key)
        ? projectScopeKeys.filter((candidate) => candidate !== key)
        : [...projectScopeKeys, key],
    ),
  );
  const showProjectEnvironments = useScopedGroups || projectGroupsSpanEnvironments(projectGroups);
  const sharedRepositories = useScopedGroups ? repositoriesInMultipleEnvironments(projects) : null;
  const projectEnvironmentLabels = new Map(
    scopeGroups.flatMap((group) => {
      const label = environmentLabelById.get(group.environmentId);
      const shared = group.memberProjects.some(
        ({ repositoryIdentity }) =>
          repositoryIdentity != null &&
          sharedRepositories?.has(repositoryGroupingKeyOf(repositoryIdentity)),
      );
      return shared && label !== undefined ? [[group.projectKey, label] as const] : [];
    }),
  );
  const scopedProjectGroups = visibleRouteScope?.widenProjects
    ? []
    : useScopedGroups
      ? scopeGroups.filter((group) => projectScopeKeys.includes(group.projectKey))
      : chosenProjectGroups;

  const searchEnvironmentIds = connectedEnvironmentIds.filter(
    (id) =>
      (visibleEnvironmentId === null || id === visibleEnvironmentId) &&
      (searchableEnvironmentIds === null || searchableEnvironmentIds.has(id)),
  );
  return {
    selector: {
      environments: sidebarEnvironments.orderedEnvironments,
      selected: visibleEnvironmentId,
      onSelect: selectEnvironment,
    },
    menu: {
      scopeGroups,
      scopedProjectGroups,
      projectScopeKeys,
      showProjectEnvironments,
      projectEnvironmentLabels,
      onSetProjectScopeKeys: setProjectScopeKeys,
      onToggleProjectScopeKey: toggleProjectScopeKey,
    },
    searchEnvironmentIds,
    threadFilters: {
      grouping: catalog.environmentGrouping,
      threads:
        visibleEnvironmentId === null
          ? input.listedThreads
          : input.listedThreads.filter((thread) => thread.environmentId === visibleEnvironmentId),
      selectedEnvironmentId: visibleEnvironmentId,
      scopedProjectKeys,
      connectedEnvironmentIds,
      folderGroups: input.boringSidebarEnabled
        ? scopedProjectGroups.length === 0
          ? eligibleProjectGroups
          : scopedProjectGroups
        : null,
      keepEmptyFolders: (group: SidebarProjectSnapshot) =>
        !group.archived && (scopedProjectGroups.length > 0 || group.pinned),
    },
  };
}
