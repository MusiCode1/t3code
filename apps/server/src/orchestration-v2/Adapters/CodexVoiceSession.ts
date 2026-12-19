import {
  VoiceOperationError,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ExecutionNode,
  type ProviderTurnId,
  type ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type { CodexAppServerClient } from "effect-codex-app-server/client";
import type * as CodexErrors from "effect-codex-app-server/errors";
import type * as CodexRpc from "effect-codex-app-server/rpc";
import type * as CodexSchema from "effect-codex-app-server/schema";
import type * as DateTime from "effect/DateTime";
import type * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import type * as Scope from "effect/Scope";
import { CODEX_DRIVER_KIND as CODEX_PROVIDER } from "./CodexAdapterSupport.ts";
import type * as CodexRealtimeVoice from "./CodexRealtimeVoice.ts";
import { parseCodexVoiceHandoff } from "./CodexVoiceHandoff.ts";
import { makeCodexVoiceTurnGate } from "./CodexVoiceTurnGate.ts";

type Voice = Effect.Success<ReturnType<typeof CodexRealtimeVoice.register>>;
type RuntimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy;
type UserItem = Extract<CodexSchema.V2ItemStartedNotification__ThreadItem, { type: "userMessage" }>;
type MessageText = (content: UserItem["content"]) => string;

interface VoiceTurn {
  voiceInputItems?: Set<string>;
  readonly subagent: unknown;
  readonly projectionThreadId: ThreadId;
  readonly projectionRunId: ProviderAdapter.ProviderAdapterTurnInput["runId"] | null;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly providerTurnId: ProviderTurnId;
  readonly rootNodeId: OrchestrationV2ExecutionNode["id"];
}

export function makeTranscriptWriter<T extends VoiceTurn>(
  voice: Voice | undefined,
  {
    idAllocator,
    resolveItemPosition,
    emitProviderEvent,
    codexUserMessageText,
    codexNativeItemRef,
  }: {
    readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
    readonly resolveItemPosition: (
      context: T,
      id: string,
      startedAt?: DateTime.Utc,
    ) => Effect.Effect<{ ordinal: number; startedAt: DateTime.Utc }>;
    readonly emitProviderEvent: (
      event: ProviderAdapter.ProviderAdapterEvent,
    ) => Effect.Effect<void>;
    readonly codexUserMessageText: MessageText;
    readonly codexNativeItemRef: (id: string) => {
      driver: typeof CODEX_PROVIDER;
      nativeId: string;
      strength: "strong";
    };
  },
) {
  // Item notifications already run in the session span.
  return Effect.fnUntraced(function* (context: T, item: UserItem, nativeStartedAt?: DateTime.Utc) {
    const nativeThread = context.providerThread.nativeThreadRef?.nativeId;
    if (context.subagent !== null || context.projectionRunId === null || nativeThread == null)
      return;
    if (context.voiceInputItems === undefined && voice?.inputFor(nativeThread) === undefined)
      return;
    if (context.voiceInputItems?.has(item.id) === true) return;
    const handoff = parseCodexVoiceHandoff(codexUserMessageText(item.content));
    if (handoff?.kind !== "handoff") return;
    const { ordinal, startedAt } = yield* resolveItemPosition(context, item.id, nativeStartedAt);
    const runId = context.projectionRunId;
    const write = Effect.fnUntraced(function* (existing?: ProviderAdapter.VoiceTranscriptIdentity) {
      const messageId =
        existing?.messageId ??
        idAllocator.derive.messageFromProviderItem({
          driver: CODEX_PROVIDER,
          nativeItemId: item.id,
        });
      const common = {
        threadId: context.projectionThreadId,
        runId,
        nodeId: context.rootNodeId,
        createdBy: "user" as const,
        creationSource: "provider" as const,
        text: handoff.text,
        attachments: [],
        updatedAt: startedAt,
      };
      yield* emitProviderEvent({
        type: "message.updated",
        driver: CODEX_PROVIDER,
        message: {
          ...common,
          id: messageId,
          role: "user",
          voiceSource: "handoff",
          streaming: false,
          createdAt: startedAt,
        },
      });
      yield* emitProviderEvent({
        type: "turn_item.updated",
        driver: CODEX_PROVIDER,
        turnItem: {
          ...common,
          id:
            existing?.turnItemId ??
            idAllocator.derive.turnItemFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId: item.id,
            }),
          type: "user_message",
          voiceSource: "handoff",
          inputIntent: "steer",
          messageId,
          providerThreadId: context.providerThread.id,
          providerTurnId: context.providerTurnId,
          nativeItemRef: codexNativeItemRef(item.id),
          parentItemId: null,
          ordinal,
          status: "completed",
          title: null,
          startedAt,
          completedAt: startedAt,
        },
      });
    });
    const reconcile = voice?.inputFor(nativeThread)?.reconcileUserTranscript;
    yield* reconcile ? reconcile(handoff.text, write, () => true) : write();
    (context.voiceInputItems ??= new Set()).add(item.id);
  });
}

export function makeRouter(
  scope: Scope.Scope,
  client: CodexAppServerClient["Service"],
  voice: Voice | undefined,
  codexUserMessageText: MessageText,
) {
  const voiceTurns = makeCodexVoiceTurnGate(scope);
  type TurnNotification = {
    readonly threadId: string;
    readonly turnId?: string | null;
    readonly turn?: { readonly id: string };
  };

  const handleTurnNotification = <M extends CodexRpc.ServerNotificationMethod>(
    method: M,
    handler: (
      payload: CodexRpc.ServerNotificationParamsByMethod[M],
    ) => Effect.Effect<void, CodexErrors.CodexAppServerError>,
  ) =>
    client.handleServerNotification(method, (payload) => {
      if (voice === undefined) return handler(payload);
      const notification = payload as TurnNotification;
      const nativeTurnId = notification.turnId ?? notification.turn?.id;
      if (nativeTurnId === undefined) return handler(payload);
      let evidence: { readonly id: string; readonly text: string } | null | undefined;
      if (method === "item/started" || method === "item/completed") {
        const { item } = payload as CodexRpc.ServerNotificationParamsByMethod[
          | "item/started"
          | "item/completed"];
        if (item.type === "userMessage") {
          const parsed = parseCodexVoiceHandoff(codexUserMessageText(item.content));
          if (parsed?.kind === "handoff") evidence = { id: item.id, text: parsed.text };
          if (parsed?.kind === "tail-flush") evidence = null;
        }
      }
      return voiceTurns.route({
        nativeThreadId: notification.threadId,
        nativeTurnId,
        deliver: handler(payload).pipe(Effect.ignore),
        ...(evidence === undefined ? {} : { evidence }),
        ...(method === "turn/completed" ? { terminal: true } : {}),
      });
    });

  const begin = Effect.fnUntraced(function* (input: {
    readonly nativeThreadId: string;
    readonly nativeTurnId: string;
    readonly timestamp: () => DateTime.Utc;
    readonly root: boolean;
    readonly explicitStop: boolean;
    readonly textStartDone: Deferred.Deferred<void> | undefined;
    readonly register: (
      turnInput: ProviderAdapter.ProviderAdapterTurnInput,
      firstVoiceItemId: string,
      startedAt: DateTime.Utc,
    ) => Effect.Effect<void, ProviderAdapter.ProviderAdapterError>;
    readonly isActive: Effect.Effect<boolean>;
    readonly reject: Effect.Effect<void>;
  }) {
    const { nativeThreadId, nativeTurnId, textStartDone } = input;
    const voiceInput = voice?.inputFor(nativeThreadId);
    if (
      input.explicitStop ||
      (textStartDone === undefined && (!input.root || voiceInput === undefined))
    )
      return false;
    const startedAt = input.timestamp();
    return yield* voiceTurns.begin({
      nativeThreadId,
      nativeTurnId,
      ...(textStartDone === undefined ? {} : { textStartDone }),
      adopt: (item, isCurrent) =>
        voiceInput === undefined
          ? Effect.succeed(false)
          : voiceInput
              .adoptHandoff({
                nativeTurnId,
                nativeItemId: item.id,
                text: item.text,
                startedAt,
                isCurrent,
                register: (turnInput) => input.register(turnInput, item.id, startedAt),
              })
              .pipe(Effect.andThen(input.isActive)),
      reject: input.reject,
    });
  });
  const awaitThread = <T>(
    threadId: string,
    lookup: Effect.Effect<T | undefined>,
    retry: Effect.Effect<T | undefined>,
  ) =>
    lookup.pipe(
      Effect.filterOrElse(
        (active) => active !== undefined,
        () => voiceTurns.awaitThreadRegistration(threadId).pipe(Effect.andThen(retry)),
      ),
    );
  return {
    begin,
    handleTurnNotification,
    awaitThread,
    awaitRegistration: voiceTurns.awaitRegistration,
    claimText: voiceTurns.claimText,
  };
}

function changedPolicy(next: RuntimePolicy, current: RuntimePolicy) {
  return (
    next.runtimeMode !== current.runtimeMode ||
    next.interactionMode !== current.interactionMode ||
    // Voice runs with the thread's explicit overrides too, so only a change closes it.
    !Equal.equals(next.approvalPolicy, current.approvalPolicy) ||
    !Equal.equals(next.sandboxPolicy, current.sandboxPolicy) ||
    next.cwd !== current.cwd
  );
}

export const checkPolicy = Effect.fn("CodexVoiceSession.checkPolicy")(function* (
  voice: Voice | undefined,
  threadId: string,
  policy: RuntimePolicy,
) {
  const current = voice?.inputFor(threadId);
  if (voice === undefined || current === undefined || !changedPolicy(policy, current.runtimePolicy))
    return true;
  return yield* voice.closeForPolicyChange(threadId);
});

export const resumeDefaults = (prepare: boolean | undefined) =>
  prepare
    ? ({
        approvalPolicy: "untrusted",
        approvalsReviewer: "user",
        sandbox: "read-only",
      } as const)
    : {};

export function realtime<PolicyError, ReadError>(
  voice: Voice | undefined,
  {
    getNativeThreadId,
    ensureInitialized,
    codexTurnPermissions,
    codexRuntimeModeTurnDefaults,
    readPolicy,
    clearApprovals,
    findActiveTurnByNativeThreadId,
  }: {
    readonly getNativeThreadId: (
      thread: OrchestrationV2ProviderThread,
    ) => Effect.Effect<string, ProviderAdapter.ProviderAdapterError>;
    readonly ensureInitialized: Effect.Effect<unknown, ProviderAdapter.ProviderAdapterError>;
    readonly codexTurnPermissions: (policy: RuntimePolicy) => Effect.Effect<
      {
        readonly approvalPolicy:
          | CodexRealtimeVoice.CodexVoiceThreadPolicy["approvalPolicy"]
          | null
          | undefined;
        readonly approvalsReviewer: CodexRealtimeVoice.CodexVoiceThreadPolicy["approvalsReviewer"];
        readonly sandboxPolicy:
          | CodexRealtimeVoice.CodexVoiceThreadPolicy["sandboxPolicy"]
          | null
          | undefined;
      },
      PolicyError
    >;
    readonly codexRuntimeModeTurnDefaults: (
      mode: RuntimePolicy["runtimeMode"],
    ) => CodexRealtimeVoice.CodexVoiceThreadPolicy;
    readonly readPolicy: (id: string) => Effect.Effect<unknown, ReadError>;
    readonly clearApprovals: (id: string) => void;
    readonly findActiveTurnByNativeThreadId: (id: string) => Effect.Effect<unknown>;
  },
) {
  return voice === undefined
    ? {}
    : {
        realtimeVoice: {
          start: Effect.fn("CodexAdapter.realtimeVoice.start")(function* (voiceInput) {
            const nativeThreadId = yield* getNativeThreadId(voiceInput.providerThread);

            yield* ensureInitialized;
            const execution = yield* codexTurnPermissions(voiceInput.runtimePolicy).pipe(
              Effect.mapError((cause) => VoiceOperationError.withCause("runtime-policy", cause)),
            );
            const defaults = codexRuntimeModeTurnDefaults(voiceInput.runtimePolicy.runtimeMode);
            yield* voice.prepareVoicePolicy(nativeThreadId, readPolicy(nativeThreadId), {
              approvalPolicy: execution.approvalPolicy ?? defaults.approvalPolicy,
              approvalsReviewer: execution.approvalsReviewer,
              sandboxPolicy: execution.sandboxPolicy ?? defaults.sandboxPolicy,
            });
            clearApprovals(nativeThreadId);
            if (yield* findActiveTurnByNativeThreadId(nativeThreadId)) {
              return yield* new VoiceOperationError({ reason: "not-idle" });
            }
            return yield* voice.start(nativeThreadId, voiceInput.offer, voiceInput);
          }),
        } satisfies ProviderAdapter.ProviderAdapterRealtimeVoice,
      };
}
