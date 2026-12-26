import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  CommandId,
  DEFAULT_RUNTIME_MODE,
  EnvironmentId,
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  ThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";

import { connectionAtomRuntime } from "../../../connection/runtime";
import {
  buildModelOptions,
  resolveDefaultableModelSelection,
  resolveNewTaskModelSelection,
  serverConfigForCwd,
} from "../../../lib/modelOptions";
import { uuidv4 } from "../../../lib/uuid";
import { appAtomRegistry } from "../../../state/atom-registry";
import { environmentProjects } from "../../../state/projects";
import { serverEnvironment } from "../../../state/server";
import { environmentThreadShells } from "../../../state/threads";
import { resolveNewThreadRuntimeMode } from "../../threads/thread-settings-options";
import {
  EMPTY_ASSISTANT_THREAD_TITLE,
  isUnusedAssistantThread,
  type AssistantProjectRef,
} from "./assistantProjectThread";
import { openAssistantThread } from "./assistantNavigation";

const launchAssistantThread = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "assistant:launch-thread",
  tag: ORCHESTRATION_V2_WS_METHODS.launchThread,
});

export async function createEmptyAssistantThread(
  projectRef: AssistantProjectRef,
): Promise<ScopedThreadRef | null> {
  const environmentId = EnvironmentId.make(projectRef.environmentId);
  const projectId = ProjectId.make(projectRef.projectId);
  const project = appAtomRegistry
    .get(environmentProjects.projectsAtom)
    .find((candidate) => candidate.environmentId === environmentId && candidate.id === projectId);
  const serverConfig = serverConfigForCwd(
    appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId)),
    project?.workspaceRoot ?? null,
  );
  if (!serverConfig || !project) return null;

  const { settings } = resolveProjectSettings(serverConfig.settings, projectId, project);
  const projectDefaultSelection = resolveDefaultableModelSelection(
    serverConfig,
    settings.defaultModelSelection,
    projectId,
  );
  const modelSelection = resolveNewThreadModelSelection({
    defaultSelection: resolveNewTaskModelSelection({
      draftSelection: null,
      projectDefaultSelection,
      stickySelection: null,
      modelOptions: buildModelOptions(serverConfig, projectDefaultSelection, undefined, projectId),
    }),
    fallbackSelection: settings.fallbackModelSelection ?? null,
    providers: serverConfig.providers,
    settings,
    projectId,
    now: Date.now(),
  }).selection;
  if (!modelSelection) return null;

  const runtimeMode = resolveNewThreadRuntimeMode(
    undefined,
    DEFAULT_RUNTIME_MODE,
    serverConfig.managedPolicy,
  );
  const threadId = ThreadId.make(uuidv4());
  const commandId = CommandId.make(uuidv4());

  const result = await runAtomCommand(
    appAtomRegistry,
    launchAssistantThread,
    {
      environmentId,
      input: {
        commandId,
        creationSource: "mobile",
        threadId,
        projectId,
        title: EMPTY_ASSISTANT_THREAD_TITLE,
        generateTitle: false,
        modelSelection,
        runtimeMode,
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
      },
    },
    { reportFailure: false, reportDefect: false },
  );
  if (result._tag !== "Success") return null;
  return { environmentId, threadId: result.value.threadId };
}

/**
 * Starts a fresh voice conversation in the given project (reusing an unused empty thread
 * other than `currentThreadId` if one already exists) and switches directly into read mode.
 */
export async function startNewVoiceThreadInProject(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly currentThreadId?: ThreadId;
}): Promise<boolean> {
  const threads = appAtomRegistry.get(environmentThreadShells.threadShellsAtom);
  const reusableEmpty = threads.find(
    (thread) =>
      thread.environmentId === input.environmentId &&
      thread.projectId === input.projectId &&
      thread.id !== input.currentThreadId &&
      !thread.archivedAt &&
      !thread.deletedAt &&
      !thread.delegatedFrom &&
      isUnusedAssistantThread(thread),
  );
  if (reusableEmpty) {
    openAssistantThread(
      { environmentId: reusableEmpty.environmentId, threadId: reusableEmpty.id },
      "read",
    );
    return true;
  }
  const created = await createEmptyAssistantThread({
    environmentId: input.environmentId,
    projectId: input.projectId,
  });
  if (!created) return false;
  openAssistantThread(created, "read");
  return true;
}
