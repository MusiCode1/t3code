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
import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import { uuidv4 } from "../../../lib/uuid";
import { androidVoiceOverlay } from "./androidVoiceOverlay";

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

const emptyContext = { version: 1, records: [] } as const satisfies OrchestrationMessageContext;
const readAloudContext = {
  ...emptyContext,
  readAloud: true,
} as const satisfies OrchestrationMessageContext & { readonly readAloud: true };

export async function sendVoiceTranscript(
  thread: EnvironmentThreadShell,
  recording: SavedRecording,
  text: string,
  signal: AbortSignal,
  readAloud?: boolean,
  dispatchMode: "start" | "steer" | "queue" = "start",
): Promise<"sent" | "unconfirmed" | "refused"> {
  if (
    recording.environmentId !== thread.environmentId ||
    recording.threadId !== thread.id ||
    signal.aborted
  )
    return "refused";
  const image = await androidVoiceOverlay
    ?.consumeAssistantScreen?.(recording.environmentId, recording.threadId, recording.id)
    .catch(() => null);
  if (signal.aborted) return "refused";
  const trimmed = text.trim();
  const needsTitle =
    trimmed.length > 0 &&
    (thread.title === "New thread" || thread.latestUserAuthoredMessageAt == null);
  const result = await runAtomCommand(
    appAtomRegistry,
    threadEnvironment.startTurn,
    {
      environmentId: thread.environmentId,
      input: {
        commandId: recording.commandId,
        creationSource: "mobile",
        threadId: thread.id,
        message: {
          messageId: recording.messageId,
          role: "user",
          context: {
            ...(readAloud ? readAloudContext : emptyContext),
            dictated: true,
            ...(recording.assistant ? { assistant: recording.assistant } : {}),
          },
          text,
          attachments: image ? [image] : [],
        },
        modelSelection: thread.modelSelection,
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        createdAt: new Date().toISOString(),
        dispatchMode,
        resendAfterSocketLoss: false,
        ...(needsTitle ? { titleSeed: trimmed.slice(0, 120) } : {}),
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

export async function sendOverlayText(
  thread: EnvironmentThreadShell,
  text: string,
  readAloud?: boolean,
  dispatchMode: "start" | "steer" | "queue" = "start",
  assistant?: OrchestrationMessageContext["assistant"],
): Promise<boolean> {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const access = readVoiceTargetAccess({
    environmentId: thread.environmentId,
    threadId: thread.id,
  });
  if (!access.connected || !access.authorized || access.connection === null) return false;
  const needsTitle = thread.title === "New thread" || thread.latestUserAuthoredMessageAt == null;
  const result = await runAtomCommand(
    appAtomRegistry,
    threadEnvironment.startTurn,
    {
      environmentId: thread.environmentId,
      input: {
        commandId: CommandId.make(uuidv4()),
        creationSource: "mobile",
        threadId: thread.id,
        message: {
          messageId: MessageId.make(uuidv4()),
          role: "user",
          ...(readAloud || assistant
            ? {
                context: {
                  ...(readAloud ? readAloudContext : emptyContext),
                  ...(assistant ? { assistant } : {}),
                },
              }
            : {}),
          text: trimmed,
          attachments: [],
        },
        modelSelection: thread.modelSelection,
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        createdAt: new Date().toISOString(),
        dispatchMode,
        resendAfterSocketLoss: false,
        ...(needsTitle ? { titleSeed: trimmed.slice(0, 120) } : {}),
      },
    },
    { reportFailure: false, reportDefect: false },
  );
  return result._tag === "Success";
}
