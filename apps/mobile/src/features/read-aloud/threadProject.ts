import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { environmentThreadShells } from "../../state/threads";

const noProject = Atom.make<ProjectId | null>(null);

export function useThreadProjectId(
  environmentId: EnvironmentId,
  threadId: ThreadId | undefined,
): ProjectId | null {
  return useAtomValue(threadId ? threadProjectAtom(environmentId)(threadId) : noProject);
}

/** Changes only with the project, not with every shell update during a run. */
const threadProjectAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.family((threadId: ThreadId) =>
    Atom.make(
      (get) =>
        get(environmentThreadShells.threadShellAtom({ environmentId, threadId }))?.projectId ??
        null,
    ),
  ),
);
