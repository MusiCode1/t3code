import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useSyncExternalStore } from "react";

interface ReadingScope {
  readonly environmentId: EnvironmentId;
  readonly projectId?: ProjectId;
}

let scope: ReadingScope | undefined;
const listeners = new Set<() => void>();

/** What the read-aloud settings show: an environment, or one project in it. */
export function rememberReadingEnvironment(environmentId: EnvironmentId, projectId?: ProjectId) {
  if (scope?.environmentId === environmentId && scope.projectId === projectId) return;
  scope = projectId ? { environmentId, projectId } : { environmentId };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useReadingScope() {
  return useSyncExternalStore(subscribe, () => scope);
}
