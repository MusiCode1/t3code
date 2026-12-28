import { CommandId, NodeId, RunAttemptId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as CheckpointService from "./CheckpointService.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import type { RunExecutionServiceV2StartRootRunInput } from "./RunExecutionService.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import { nextRunOrdinal } from "./runOrdinal.ts";

class VoiceHandoffAdoptionError extends Schema.TaggedError<VoiceHandoffAdoptionError>()(
  "VoiceHandoffAdoptionError",
  { commandId: CommandId, cause: Schema.Defect() },
) {}

export interface Input {
  readonly threadId: ThreadId;
  readonly callId: string;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly modelSelection: ModelSelection;
  readonly session: ProviderAdapter.ProviderAdapterSessionRuntime;
  readonly handoff: ProviderAdapter.ProviderAdapterVoiceHandoff;
  readonly transcript?: ProviderAdapter.VoiceTranscriptIdentity;
  readonly isCurrent: () => boolean;
  readonly matchesPolicy: (policy: ProviderAdapter.ProviderAdapterRuntimePolicy) => boolean;
}

export const make = Effect.gen(function* () {
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const threadDispatch = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const runtimePolicy = yield* RuntimePolicy.RuntimePolicyV2;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const checkpointService = yield* CheckpointService.CheckpointServiceV2;

  const adopt = Effect.fn("VoiceHandoffAdoption.adopt")(function* (input: Input) {
    const { threadId, callId, handoff, providerThread: expected, session } = input;
    const nativeThread = expected.nativeThreadRef?.nativeId;
    if (nativeThread == null || !input.isCurrent()) return;
    const identity = [session.instanceId, nativeThread, handoff.nativeTurnId]
      .map((part) => `${part.length}:${part}`)
      .join("");
    const commandId = CommandId.make(`command:voice-handoff:${identity}`);
    const commandType = "voice.handoff.adopt";
    return yield* threadDispatch
      .withLock(
        threadId,
        Effect.gen(function* () {
          const { thread, runs, providerThreads, providerTurns } =
            yield* projectionStore.getThreadRecords(
              threadId,
              ["runs", "providerThreads", "providerTurns"],
              {
                runStatuses: ["preparing", "starting", "running", "waiting"],
                includeLatestRun: true,
                providerTurnThreadIds: [expected.id],
              },
            );
          const providerThread = providerThreads.find((provider) => provider.id === expected.id);
          if (
            thread.archivedAt !== null ||
            thread.deletedAt !== null ||
            thread.activeProviderThreadId !== expected.id ||
            !modelSelectionsEqual(thread.modelSelection, input.modelSelection) ||
            providerThread?.providerSessionId !== session.providerSessionId ||
            providerThread.nativeThreadRef?.nativeId !== nativeThread ||
            providerThread.status !== "idle" ||
            runs.some(
              (run) =>
                run.status === "preparing" ||
                run.status === "starting" ||
                run.status === "running" ||
                run.status === "waiting",
            ) ||
            providerTurns.some((turn) => turn.nativeTurnRef?.nativeId === handoff.nativeTurnId)
          )
            return;

          const policy = yield* runtimePolicy.resolve({
            thread,
            modelSelection: thread.modelSelection,
          });
          if (!input.matchesPolicy(policy) || !input.isCurrent()) return;
          const runId = RunId.make(`run:voice:${identity}`);
          const attemptId = RunAttemptId.make(`attempt:voice:${identity}`);
          const rootNodeId = NodeId.make(`node:voice:${identity}`);
          const messageId =
            input.transcript?.messageId ??
            idAllocator.derive.messageFromProviderItem({
              driver: providerThread.driver,
              nativeItemId: handoff.nativeItemId,
            });
          const providerTurnId = idAllocator.derive.providerTurn({
            driver: providerThread.driver,
            nativeTurnId: handoff.nativeTurnId,
          });
          const providerTurnOrdinal =
            providerTurns.reduce((max, turn) => Math.max(max, turn.ordinal), 0) + 1;
          const now = yield* DateTime.now;
          // Native tool work can begin before adoption. Keep the scope for accounting,
          // without taking a baseline that could misrepresent the pre-turn state.
          const checkpointScope = yield* checkpointService.prepareRootRunScope({
            threadId,
            runId,
            rootNodeId,
            providerThreadId: providerThread.id,
            cwd: policy.cwd ?? session.providerSession.cwd ?? process.cwd(),
            createdAt: now,
          });
          const ordinal = nextRunOrdinal({ runs });
          const run: OrchestrationV2Run = {
            id: runId,
            threadId,
            ordinal,
            providerInstanceId: session.instanceId,
            modelSelection: thread.modelSelection,
            providerThreadId: providerThread.id,
            userMessageId: messageId,
            rootNodeId,
            activeAttemptId: attemptId,
            status: "running",
            requestedAt: handoff.startedAt,
            startedAt: handoff.startedAt,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
            voiceCallId: callId,
          };
          const attempt: OrchestrationV2RunAttempt = {
            id: attemptId,
            runId,
            attemptOrdinal: 1,
            rootNodeId,
            providerInstanceId: session.instanceId,
            providerThreadId: providerThread.id,
            providerTurnId,
            nativeThreadId: nativeThread,
            startedModes: {
              runtimeMode: policy.runtimeMode,
              interactionMode: policy.interactionMode,
            },
            reason: "initial",
            status: "running",
            startedAt: handoff.startedAt,
            completedAt: null,
          };
          const rootNode: OrchestrationV2ExecutionNode = {
            id: rootNodeId,
            threadId,
            runId,
            parentNodeId: null,
            rootNodeId,
            kind: "root_turn",
            status: "running",
            countsForRun: true,
            providerThreadId: providerThread.id,
            providerTurnId,
            nativeItemRef: null,
            runtimeRequestId: null,
            checkpointScopeId: checkpointScope.id,
            startedAt: handoff.startedAt,
            completedAt: null,
          };
          const providerTurn: OrchestrationV2ProviderTurn = {
            id: providerTurnId,
            providerThreadId: providerThread.id,
            nodeId: rootNodeId,
            runAttemptId: attemptId,
            nativeTurnRef: {
              driver: providerThread.driver,
              nativeId: handoff.nativeTurnId,
              strength: "strong",
            },
            ordinal: providerTurnOrdinal,
            status: "running",
            startedAt: handoff.startedAt,
            completedAt: null,
          };
          const message: OrchestrationV2ConversationMessage = {
            id: messageId,
            threadId,
            runId,
            nodeId: rootNodeId,
            voiceSource: "handoff",
            createdBy: "user",
            creationSource: "provider",
            role: "user",
            text: handoff.text,
            attachments: [],
            streaming: false,
            createdAt: handoff.startedAt,
            updatedAt: now,
          };
          const turnItem: OrchestrationV2TurnItem = {
            type: "user_message",
            id:
              input.transcript?.turnItemId ??
              idAllocator.derive.turnItemFromProviderItem({
                driver: providerThread.driver,
                nativeItemId: handoff.nativeItemId,
              }),
            threadId,
            runId,
            nodeId: rootNodeId,
            providerThreadId: providerThread.id,
            providerTurnId,
            nativeItemRef: {
              driver: providerThread.driver,
              nativeId: handoff.nativeItemId,
              strength: "strong",
            },
            parentItemId: null,
            ordinal: providerTurnOrdinal * 100,
            status: "completed",
            title: null,
            startedAt: handoff.startedAt,
            completedAt: handoff.startedAt,
            updatedAt: now,
            messageId,
            voiceSource: "handoff",
            inputIntent: "turn_start",
            createdBy: "user",
            creationSource: "provider",
            text: handoff.text,
            attachments: [],
          };
          const activeProviderThread = {
            ...providerThread,
            firstRunOrdinal: providerThread.firstRunOrdinal ?? ordinal,
            lastRunOrdinal: ordinal,
            status: "active",
            updatedAt: now,
          } as const;
          const events = yield* Effect.forEach(
            [
              { type: "run.created", payload: run },
              { type: "run-attempt.created", payload: attempt },
              { type: "node.updated", payload: rootNode },
              { type: "provider-thread.updated", payload: activeProviderThread },
              { type: "provider-turn.updated", payload: providerTurn },
              { type: "checkpoint-scope.created", payload: checkpointScope },
              { type: "message.updated", payload: message },
              { type: "turn-item.updated", payload: turnItem },
            ] as const,
            (event) =>
              idAllocator.allocate.event({ threadId, commandId }).pipe(
                Effect.map((id): OrchestrationV2DomainEvent => ({
                  id,
                  threadId,
                  runId,
                  nodeId: rootNodeId,
                  driver: providerThread.driver,
                  providerInstanceId: session.instanceId,
                  occurredAt: now,
                  ...event,
                })),
              ),
          );
          if (!input.isCurrent()) return;
          const commit = yield* eventSink.commitCommand({
            commandId,
            commandType,
            threadId,
            acceptedAt: now,
            events,
            effects: [],
          });
          if (!commit.committed) return;
          return {
            commandId,
            appThread: thread,
            providerSessionId: session.providerSessionId,
            session,
            run,
            rootNode,
            checkpointScope,
            providerThread: activeProviderThread,
            attempt,
            attemptId,
            providerTurnOrdinal,
            adoptTurn: handoff.register,
            message: { ...message, messageId },
            modelSelection: thread.modelSelection,
            runtimePolicy: policy,
          } satisfies RunExecutionServiceV2StartRootRunInput;
        }),
      )
      .pipe(Effect.mapError((cause) => new VoiceHandoffAdoptionError({ commandId, cause })));
  });

  return adopt;
});
