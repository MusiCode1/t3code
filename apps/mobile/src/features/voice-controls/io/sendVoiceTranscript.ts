import {
  AuthOrchestrationOperateScope,
  CommandId,
  MessageId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { Option } from "effect";
import { appAtomRegistry } from "../../../state/atom-registry";
import { threadEnvironment } from "../../../state/threads";
import { environmentPresentations } from "../../../state/presentation";
import { environmentSession, readEnvironmentScope } from "../../../state/session";
import { uuidv4 } from "../../../lib/uuid";

export function readVoiceTargetAccess(ref: ScopedThreadRef) {
  return {
    connection: Option.getOrNull(
      appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(ref.environmentId)),
    ),
    authorized: readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope),
    connected:
      appAtomRegistry.get(environmentPresentations.presentationAtom(ref.environmentId))?.connection
        .phase === "connected",
  };
}

export async function sendVoiceTranscript(
  thread: EnvironmentThreadShell,
  text: string,
  signal: AbortSignal,
) {
  const result = await runAtomCommand(
    appAtomRegistry,
    threadEnvironment.startTurn,
    {
      environmentId: thread.environmentId,
      input: {
        commandId: CommandId.make(uuidv4()),
        creationSource: "mobile",
        threadId: thread.id,
        message: { messageId: MessageId.make(uuidv4()), role: "user", text, attachments: [] },
        modelSelection: thread.modelSelection,
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        createdAt: new Date().toISOString(),
        dispatchMode: "start",
        resendAfterSocketLoss: false,
      },
    },
    { signal, reportFailure: false, reportDefect: false },
  );
  return result._tag === "Success";
}
