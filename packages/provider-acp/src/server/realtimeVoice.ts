import type {
  MessageId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProviderThread,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { VoiceOperationError } from "@t3tools/contracts/voice";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import { mcpToolPresentation } from "@t3tools/provider-core/server/mcpToolPresentation";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import type { AcpSubagentTranscriptEntry } from "./adapter.ts";
import { unknownRecord } from "./clientPolicy.ts";
import { extractMcpToolCallIdentity, type AcpToolCallState } from "./runtimeModel.ts";

export interface AcpVoiceToolBase {
  readonly id: TurnItemId;
  readonly threadId: ThreadId;
  readonly runId: OrchestrationV2TurnItem["runId"];
  readonly nodeId: OrchestrationV2TurnItem["nodeId"];
  readonly providerThreadId: ProviderThreadId | null;
  readonly providerTurnId: ProviderTurnId;
  readonly nativeItemRef: NonNullable<OrchestrationV2TurnItem["nativeItemRef"]>;
  readonly parentItemId: null;
  readonly ordinal: number;
  readonly status: "pending" | "running" | "waiting" | "completed" | "failed" | "interrupted";
  readonly title: string | null;
  readonly startedAt: DateTime.Utc;
  readonly completedAt: DateTime.Utc | null;
  readonly updatedAt: DateTime.Utc;
}

/** Emits adopted voice-handoff work onto the ACP session's event stream. */
export interface AcpVoiceTurnEmitter {
  readonly deriveTurnId: (nativeTurnId: string) => ProviderTurnId;
  readonly emitEntry: (input: {
    readonly turnInput: ProviderAdapter.ProviderAdapterTurnInput;
    readonly providerTurnId: ProviderTurnId;
    readonly nativeItemId: string;
    readonly entry: AcpSubagentTranscriptEntry;
    readonly ordinal: number;
    readonly startedAt: DateTime.Utc;
  }) => Effect.Effect<void>;
  readonly finishTurn: (input: {
    readonly turnInput: ProviderAdapter.ProviderAdapterTurnInput;
    readonly providerTurnId: ProviderTurnId;
    readonly status: "completed" | "interrupted";
  }) => Effect.Effect<void>;
}

interface VoiceToolOptions {
  readonly acpMcpToolCallOutput: (rawOutput: unknown) => unknown;
  readonly buildAcpStandardToolTurnItem: (input: {
    readonly base: AcpVoiceToolBase;
    readonly toolCall: AcpToolCallState;
    readonly searchedFile: boolean;
  }) => OrchestrationV2TurnItem;
}

function voiceToolTurnItem(
  deps: VoiceToolOptions,
  base: AcpVoiceToolBase,
  toolCall: AcpToolCallState,
  searchedFile: boolean,
): OrchestrationV2TurnItem {
  const rawOutput = toolCall.data.rawOutput ?? toolCall.data.content;
  const rawInputRecord = unknownRecord(toolCall.data.rawInput);
  const rawOutputRecord = unknownRecord(rawOutput);
  const mcpIdentity = extractMcpToolCallIdentity(toolCall);
  return mcpIdentity !== undefined
    ? {
        ...base,
        ...mcpToolPresentation({
          serverName: mcpIdentity.server,
          toolName: mcpIdentity.tool,
          source: unknownRecord((unknownRecord(rawOutputRecord?.result) ?? rawOutputRecord)?._meta)
            ?.source,
        }),
        type: "dynamic_tool",
        toolName: `${mcpIdentity.server}.${mcpIdentity.tool}`,
        input:
          mcpIdentity.input ?? unknownRecord(rawInputRecord?.arguments) ?? rawInputRecord ?? {},
        ...(rawOutput === undefined ? {} : { output: deps.acpMcpToolCallOutput(rawOutput) }),
      }
    : deps.buildAcpStandardToolTurnItem({ base, toolCall, searchedFile });
}

interface VoiceEventOptions {
  readonly driver: ProviderDriverKind;
  readonly emitProviderEvent: (event: ProviderAdapter.ProviderAdapterEvent) => Effect.Effect<void>;
  readonly deriveTurnId: (nativeTurnId: string) => ProviderTurnId;
  readonly deriveTurnItemId: (nativeItemId: string) => TurnItemId;
  readonly deriveMessageId: (nativeItemId: string) => MessageId;
}

export function makeAcpVoiceTurnEmitter(
  deps: VoiceEventOptions & {
    readonly buildToolTurnItem: (
      base: AcpVoiceToolBase,
      toolCall: AcpToolCallState,
    ) => Effect.Effect<OrchestrationV2TurnItem>;
  },
): AcpVoiceTurnEmitter {
  const { driver, emitProviderEvent } = deps;
  const mapToolStatus = (
    status: AcpToolCallState["status"],
    projected?: "interrupted",
  ): AcpVoiceToolBase["status"] => {
    if (projected !== undefined) return projected;
    switch (status) {
      case "pending":
        return "pending";
      case "completed":
        return "completed";
      case "failed":
        return "failed";
      default:
        return "running";
    }
  };
  const completedAtFor = (status: AcpVoiceToolBase["status"], now: DateTime.Utc) =>
    status === "completed" || status === "failed" || status === "interrupted" ? now : null;

  return {
    deriveTurnId: deps.deriveTurnId,
    emitEntry: Effect.fn("AcpVoiceTurnEmitter.emitEntry")(function* ({
      turnInput,
      providerTurnId,
      nativeItemId,
      entry,
      ordinal,
      startedAt,
    }) {
      const now = yield* DateTime.now;
      const nativeItemRef = { driver, nativeId: nativeItemId, strength: "strong" as const };
      const itemId = deps.deriveTurnItemId(nativeItemId);
      switch (entry.kind) {
        case "reasoning":
          return yield* emitProviderEvent({
            type: "turn_item.updated",
            driver,
            turnItem: {
              id: itemId,
              threadId: turnInput.threadId,
              runId: turnInput.runId,
              nodeId: turnInput.rootNodeId,
              providerThreadId: turnInput.providerThread.id,
              providerTurnId,
              nativeItemRef,
              parentItemId: null,
              ordinal,
              status: entry.status,
              title: entry.title ?? "Thinking",
              startedAt,
              completedAt: entry.status === "completed" ? now : null,
              updatedAt: now,
              type: "reasoning",
              text: entry.text,
              streaming: entry.status === "running",
            },
          });
        case "assistant_message": {
          const messageId = deps.deriveMessageId(nativeItemId);
          const occurredAt = entry.createdAt ?? now;
          yield* emitProviderEvent({
            type: "message.updated",
            driver,
            message: {
              id: messageId,
              threadId: turnInput.threadId,
              runId: turnInput.runId,
              nodeId: turnInput.rootNodeId,
              createdBy: "agent",
              creationSource: "provider",
              role: "assistant",
              text: entry.text,
              streaming: false,
              attachments: [],
              createdAt: occurredAt,
              updatedAt: now,
            },
          });
          return yield* emitProviderEvent({
            type: "turn_item.updated",
            driver,
            turnItem: {
              id: itemId,
              threadId: turnInput.threadId,
              runId: turnInput.runId,
              nodeId: turnInput.rootNodeId,
              providerThreadId: turnInput.providerThread.id,
              providerTurnId,
              nativeItemRef,
              parentItemId: null,
              ordinal,
              status: "completed",
              title: null,
              startedAt: occurredAt,
              completedAt: occurredAt,
              updatedAt: now,
              type: "assistant_message",
              messageId,
              text: entry.text,
              streaming: false,
              attachments: [],
            },
          });
        }
        case "error":
          return yield* emitProviderEvent({
            type: "turn_item.updated",
            driver,
            turnItem: {
              id: itemId,
              threadId: turnInput.threadId,
              runId: turnInput.runId,
              nodeId: turnInput.rootNodeId,
              providerThreadId: turnInput.providerThread.id,
              providerTurnId,
              nativeItemRef,
              parentItemId: null,
              ordinal,
              status: "failed",
              title: null,
              startedAt,
              completedAt: now,
              updatedAt: now,
              type: "error",
              failure: makeProviderFailure({ class: "provider_error", message: entry.message }),
            },
          });
        case "tool": {
          const status = mapToolStatus(entry.toolCall.status, entry.projectedStatus);
          const turnItem = yield* deps.buildToolTurnItem(
            {
              id: itemId,
              threadId: turnInput.threadId,
              runId: turnInput.runId,
              nodeId: turnInput.rootNodeId,
              providerThreadId: turnInput.providerThread.id,
              providerTurnId,
              nativeItemRef,
              parentItemId: null,
              ordinal,
              status,
              title: entry.toolCall.title ?? null,
              startedAt,
              completedAt: completedAtFor(status, now),
              updatedAt: now,
            },
            entry.toolCall,
          );
          return yield* emitProviderEvent({ type: "turn_item.updated", driver, turnItem });
        }
        case "user_message":
          return;
      }
    }),
    finishTurn: Effect.fn("AcpVoiceTurnEmitter.finishTurn")(function* ({
      turnInput,
      providerTurnId,
      status,
    }) {
      yield* emitProviderEvent({
        type: "turn.terminal",
        driver,
        providerThreadId: turnInput.providerThread.id,
        providerTurnId,
        runOrdinal: turnInput.runOrdinal,
        status,
        failure: null,
        threadDisposition: "reusable",
      });
    }),
  };
}

/** Starts a provider's call on a conversation that no ACP process holds. */
export type AcpRealtimeVoice = (input: {
  readonly sessionId: string;
  readonly cwd: string;
  readonly processEnvironment?: NodeJS.ProcessEnv | undefined;
  readonly call: Parameters<ProviderAdapter.ProviderAdapterRealtimeVoice["start"]>[0];
  readonly turnEmitter?: AcpVoiceTurnEmitter | undefined;
}) => Effect.Effect<
  ProviderAdapter.ProviderAdapterRealtimeVoiceCall,
  VoiceOperationError,
  Scope.Scope
>;

export function makeAcpRealtimeVoice(
  voice: AcpRealtimeVoice | undefined,
  deps: VoiceEventOptions &
    VoiceToolOptions & {
      readonly cwd: string | null;
      readonly isSearchedFile: (toolCall: AcpToolCallState) => Effect.Effect<boolean>;
      readonly nativeThreadId: (
        driver: ProviderDriverKind,
        thread: OrchestrationV2ProviderThread,
      ) => Effect.Effect<string, ProviderAdapter.ProviderAdapterProtocolError>;
      readonly takeVoiceSession: (
        sessionId: string,
      ) => Effect.Effect<Scope.Scope, VoiceOperationError, Scope.Scope>;
      readonly readSessionMcpContext: (threadId: ThreadId | null) => Effect.Effect<{
        readonly processEnvironment?: NodeJS.ProcessEnv;
      }>;
    },
): Pick<ProviderAdapter.ProviderAdapterSessionRuntime, "realtimeVoice"> {
  if (voice === undefined) return {};
  return {
    realtimeVoice: {
      start: Effect.fn("AcpAdapter.realtimeVoice.start")(function* (call) {
        const sessionId = yield* deps.nativeThreadId(deps.driver, call.providerThread);
        const scope = yield* deps.takeVoiceSession(sessionId);
        const { processEnvironment } = yield* deps.readSessionMcpContext(
          call.providerThread.appThreadId,
        );
        return yield* voice({
          sessionId,
          cwd: deps.cwd ?? process.cwd(),
          processEnvironment,
          call,
          turnEmitter: makeAcpVoiceTurnEmitter({
            ...deps,
            buildToolTurnItem: (base, toolCall) =>
              Effect.map(deps.isSearchedFile(toolCall), (searchedFile) =>
                voiceToolTurnItem(deps, base, toolCall, searchedFile),
              ),
          }),
        }).pipe(Scope.provide(scope));
      }),
    },
  };
}

/** Lets one voice call at a time take a session's conversation from its ACP process. */
export function makeVoiceOwner(driver: ProviderDriverKind) {
  let owner: Scope.Closeable | undefined;
  return {
    rejectDuringCall: Effect.suspend(() =>
      owner === undefined
        ? Effect.void
        : Effect.fail(
            new ProviderAdapter.ProviderAdapterProtocolError({
              driver,
              detail: "A voice call owns this conversation",
              reason: "voice_call_open",
            }),
          ),
    ),
    /** Returns the scope the call runs in. Run it while no other runtime transition can start. */
    take: Effect.fn("AcpVoiceOwner.take")(function* <E, R, E2, R2>(input: {
      readonly isBusy: Effect.Effect<boolean, E, R>;
      readonly releaseAgent: Effect.Effect<void, E2, R2>;
    }) {
      if (owner !== undefined) return yield* new VoiceOperationError({ reason: "already-started" });
      if (yield* input.isBusy) return yield* new VoiceOperationError({ reason: "not-idle" });
      const scope = yield* Scope.fork(yield* Effect.scope);
      owner = scope;
      // Added first, so it runs after the call's own process has ended.
      yield* Scope.addFinalizer(
        scope,
        Effect.sync(() => {
          owner = undefined;
        }),
      );
      yield* input.releaseAgent;
      return scope;
    }, Effect.uninterruptible),
    release: Effect.suspend(() =>
      owner === undefined ? Effect.void : Scope.close(owner, Exit.void),
    ),
  };
}
