import type {
  OrchestrationV2Command,
  OrchestrationV2DispatchProvenance,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

type Dispatch = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
type Origin = OrchestrationV2DispatchProvenance & { readonly threadId: ThreadId };

// Bound to one command and message: nested wakes cannot inherit an intake's fresh proof.
export const DispatchOrigin = Context.Reference<Origin | undefined>(
  "t3/orchestration-v2/DispatchOrigin",
  { defaultValue: () => undefined },
);

export const withDispatchOrigin = (
  command: Pick<Dispatch, "commandId" | "threadId" | "messageId">,
  kind: Origin["kind"],
) =>
  Effect.provideService(DispatchOrigin, {
    commandId: command.commandId,
    threadId: command.threadId,
    messageId: command.messageId,
    kind,
  });

export const withIntakeOrigin =
  (command: OrchestrationV2Command) =>
  <A, E, R>(dispatch: Effect.Effect<A, E, R>) =>
    command.type === "message.dispatch" ? withDispatchOrigin(command, "fresh")(dispatch) : dispatch;

export function dispatchProvenance(
  command: Dispatch,
  origin: Origin | undefined,
  reusedMessage = false,
): OrchestrationV2DispatchProvenance {
  const sourceRunId =
    command.restartContinuationOfRunId ??
    command.manualContinuationOfRunId ??
    command.usageLimitContinuationOfRunId ??
    command.steerFollowUpOfRunId;
  const kind =
    reusedMessage ||
    sourceRunId !== undefined ||
    command.notification !== undefined ||
    command.delegatedCompletion !== undefined ||
    command.idleCompaction !== undefined
      ? "continuation"
      : origin?.commandId === command.commandId &&
          origin.threadId === command.threadId &&
          origin.messageId === command.messageId
        ? origin.kind
        : "unknown";
  return { commandId: command.commandId, messageId: command.messageId, kind };
}

export function runProvenance(
  command: Dispatch,
  origin: Origin | undefined,
  originKind: Origin["kind"] | undefined,
  messages: ReadonlyArray<{ readonly id: Dispatch["messageId"] }>,
) {
  return dispatchProvenance(
    command,
    originKind === undefined ? origin : { ...command, kind: originKind },
    messages.some((message) => message.id === command.messageId),
  );
}
