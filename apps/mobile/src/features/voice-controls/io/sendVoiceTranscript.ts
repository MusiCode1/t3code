import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { shouldRetryThreadOutboxDelivery } from "@t3tools/client-runtime/state/thread-outbox";
import * as Option from "effect/Option";
import { appAtomRegistry } from "../../../state/atom-registry";
import { threadEnvironment } from "../../../state/threads";
import { environmentPresentations } from "../../../state/presentation";
import { environmentSession, readEnvironmentScope } from "../../../state/session";
import type { SavedRecording } from "../core/savedRecording";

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
  recording: SavedRecording,
  text: string,
  signal: AbortSignal,
): Promise<"sent" | "unconfirmed" | "refused"> {
  const result = await runAtomCommand(
    appAtomRegistry,
    threadEnvironment.startTurn,
    {
      environmentId: thread.environmentId,
      input: {
        commandId: recording.commandId,
        creationSource: "mobile",
        threadId: thread.id,
        message: { messageId: recording.messageId, role: "user", text, attachments: [] },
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
  if (result._tag === "Success") return "sent";
  if (signal.aborted) return "unconfirmed";
  // Anything short of a refusal may still have reached the server, so its ids stay in use.
  return shouldRetryThreadOutboxDelivery(squashAtomCommandFailure(result))
    ? "unconfirmed"
    : "refused";
}
