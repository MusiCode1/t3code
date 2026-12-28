import * as VoiceTranscript from "./VoiceTranscript.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  VoiceCallEvent,
  VoiceCallInput,
  VoiceStartInput,
  VoiceStartResult,
} from "@t3tools/contracts/voice";
import { VoiceOperationError } from "@t3tools/contracts/voice";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as RunExecutionService from "./RunExecutionService.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";

type VoiceInput = Parameters<ProviderAdapter.ProviderAdapterRealtimeVoice["start"]>[0];

interface LiveCall {
  readonly callId: string;
  readonly scope: Scope.Closeable;
  readonly terminal: Deferred.Deferred<"closed" | "error">;
  /** Set once the provider accepted the call. */
  started?: Pick<ProviderAdapter.ProviderAdapterRealtimeVoiceCall, "answer" | "audio">;
  closing: boolean;
  subscribers: number;
  leaseRevision: number;
}

export class RealtimeVoice extends Context.Service<
  RealtimeVoice,
  {
    readonly start: (
      input: VoiceStartInput,
    ) => Effect.Effect<VoiceStartResult, VoiceOperationError>;
    readonly stop: (input: VoiceCallInput) => Effect.Effect<void, VoiceOperationError>;
    readonly subscribe: (
      input: VoiceCallInput,
    ) => Stream.Stream<VoiceCallEvent, VoiceOperationError>;
    /** fork(realtime-voice) server-audio: Audio of a call that runs through the server. Holding it keeps the call open. */
    readonly openAudio: (
      input: VoiceCallInput,
    ) => Effect.Effect<
      ProviderAdapter.ProviderAdapterVoiceAudio & { readonly ended: Effect.Effect<void> },
      VoiceOperationError,
      Scope.Scope
    >;
  }
>()("t3/orchestration-v2/RealtimeVoice") {}

export const unavailable = RealtimeVoice.of({
  start: Effect.fn("RealtimeVoice.unavailable.start")(() =>
    Effect.fail(new VoiceOperationError({ reason: "unavailable" })),
  ),
  stop: Effect.fn("RealtimeVoice.unavailable.stop")(() => Effect.void),
  subscribe: () => Stream.succeed({ status: "closed" }),
  openAudio: Effect.fn("RealtimeVoice.unavailable.openAudio")(() =>
    Effect.fail(new VoiceOperationError({ reason: "unavailable" })),
  ),
});

const startResult = (callId: string, { answer }: NonNullable<LiveCall["started"]>) => ({
  callId,
  ...(answer === undefined ? {} : { answer }),
});

const reconnectGrace = "45 seconds";
const cancelledAttemptTtlMs = 120_000;
const maxCancelledAttempts = 512;
const activeRunStatuses = ["preparing", "starting", "running", "waiting"] as const;

const make = Effect.gen(function* () {
  const projection = yield* ProjectionStore.ProjectionStoreV2;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const runExecution = yield* RunExecutionService.RunExecutionServiceV2;
  const policies = yield* RuntimePolicy.RuntimePolicyV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const adapters = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  const layerScope = yield* Effect.scope;
  const locks = yield* KeyedLock.make<ThreadId>();
  const calls = new Map<ThreadId, LiveCall>();
  const cancelledAttempts = new Map<string, number>();
  const attemptKey = ({ threadId, callId }: VoiceCallInput) => JSON.stringify([threadId, callId]);

  const rememberCancellation = Effect.fnUntraced(function* (input: VoiceCallInput) {
    const now = yield* Clock.currentTimeMillis;
    const key = attemptKey(input);
    cancelledAttempts.delete(key);
    cancelledAttempts.set(key, now + cancelledAttemptTtlMs);
    for (const [oldest, expiry] of cancelledAttempts) {
      if (expiry > now && cancelledAttempts.size <= maxCancelledAttempts) break;
      cancelledAttempts.delete(oldest);
    }
  });

  const finish = Effect.fn("RealtimeVoice.finish")(function* (
    threadId: ThreadId,
    call: LiveCall,
    status: "closed" | "error",
    exit: Exit.Exit<unknown, unknown> = Exit.void,
  ) {
    if (calls.get(threadId) !== call) return;
    call.closing = true;
    yield* Scope.close(call.scope, exit).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          yield* rememberCancellation({ threadId, callId: call.callId });
          calls.delete(threadId);
          yield* Deferred.succeed(call.terminal, status);
        }),
      ),
    );
    yield* Effect.logInfo("voice.call", { threadId, callId: call.callId, status });
  }, Effect.uninterruptible);

  const expireWhenUnobserved = Effect.fn("RealtimeVoice.expireWhenUnobserved")(function* (
    threadId: ThreadId,
    call: LiveCall,
  ) {
    const revision = ++call.leaseRevision;
    yield* Deferred.await(call.terminal).pipe(
      Effect.asVoid,
      Effect.timeoutOrElse({
        duration: reconnectGrace,
        orElse: () =>
          locks.withLock(
            threadId,
            Effect.suspend(() =>
              call.subscribers === 0 && call.leaseRevision === revision
                ? finish(threadId, call, "error")
                : Effect.void,
            ),
          ),
      }),
      Effect.forkIn(layerScope),
    );
  });

  const observe = (threadId: ThreadId, call: LiveCall) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        call.subscribers++;
        call.leaseRevision++;
      }),
      () =>
        Effect.suspend(() =>
          --call.subscribers === 0 && !call.closing
            ? expireWhenUnobserved(threadId, call)
            : Effect.void,
        ),
    );

  const loadError = () => new VoiceOperationError({ reason: "not-loaded" });

  const selectThread = Effect.fn("RealtimeVoice.selectThread")(function* (threadId: ThreadId) {
    const { thread, providerThreads, providerSessions, runs } = yield* projection
      .getThreadRecords(threadId, ["providerThreads", "providerSessions", "runs"], {
        runStatuses: activeRunStatuses,
      })
      .pipe(Effect.mapError((cause) => VoiceOperationError.withCause("unavailable", cause)));
    if (thread.archivedAt !== null || thread.deletedAt !== null) {
      return yield* new VoiceOperationError({ reason: "unavailable" });
    }
    const providerThread = providerThreads.find(
      (provider) => provider.id === thread.activeProviderThreadId,
    );
    if (
      providerThread === undefined ||
      providerThread.providerInstanceId !== thread.modelSelection.instanceId
    ) {
      return yield* new VoiceOperationError({ reason: "unavailable" });
    }
    const adapter = yield* adapters
      .get(providerThread.providerInstanceId)
      .pipe(Effect.mapError((cause) => VoiceOperationError.withCause("unavailable", cause)));
    if (!adapter.supportsRealtimeVoice) {
      return yield* new VoiceOperationError({ reason: "unavailable" });
    }
    if (runs.length > 0 || providerThread.status === "active") {
      return yield* new VoiceOperationError({ reason: "not-idle" });
    }
    const nativeThreadId = providerThread.nativeThreadRef?.nativeId;
    if (nativeThreadId == null || providerThread.ownerNodeId !== null) {
      return yield* new VoiceOperationError({ reason: "not-loaded" });
    }
    return { thread, providerThread, providerSessions, nativeThreadId };
  });

  type Selection = Effect.Success<ReturnType<typeof selectThread>>;

  const selectPolicy = Effect.fn("RealtimeVoice.selectPolicy")(function* ({ thread }: Selection) {
    const policy = yield* policies
      .resolve({ thread, modelSelection: thread.modelSelection })
      .pipe(Effect.mapError((cause) => VoiceOperationError.withCause("runtime-policy", cause)));
    // Any thread mode is allowed; the adapter applies it to turns the voice starts.
    return policy;
  });

  const loadThread = Effect.fn("RealtimeVoice.loadThread")(function* (
    { thread, providerThread, providerSessions, nativeThreadId }: Selection,
    policy: Effect.Success<ReturnType<typeof selectPolicy>>,
    sessionId: ProviderSessionId,
  ) {
    const threadId = thread.id;
    const priorSession = providerSessions.find((session) => session.id === sessionId);
    const existing = yield* sessions.get(sessionId).pipe(Effect.mapError(loadError));
    const session = Option.isSome(existing)
      ? existing.value
      : yield* sessions
          .open({
            threadId,
            providerSessionId: sessionId,
            modelSelection: thread.modelSelection,
            expectedDriver: providerThread.driver,
            runtimePolicy: policy,
            ...(priorSession === undefined ? {} : { resumeFromSession: priorSession }),
            initialNativeThreadId: nativeThreadId,
          })
          .pipe(Effect.mapError(loadError));
    const loaded = yield* session
      .resumeThread({
        providerThread: { ...providerThread, providerSessionId: sessionId },
        threadId,
        modelSelection: thread.modelSelection,
        runtimePolicy: policy,
        prepareRealtimeVoice: true,
      })
      .pipe(Effect.mapError(loadError));
    if (loaded.status !== "idle") return yield* new VoiceOperationError({ reason: "not-idle" });
    return { session, loaded };
  });

  const ensureStillIdle = Effect.fn("RealtimeVoice.ensureStillIdle")(function* (
    threadId: ThreadId,
    providerThreadId: Selection["providerThread"]["id"],
  ) {
    const selected = yield* projection
      .getThreadRecords(threadId, ["runs"], {
        runStatuses: activeRunStatuses,
      })
      .pipe(Effect.mapError(loadError));
    if (
      selected.runs.length > 0 ||
      selected.thread.activeProviderThreadId !== providerThreadId ||
      selected.thread.archivedAt !== null ||
      selected.thread.deletedAt !== null
    )
      return yield* new VoiceOperationError({ reason: "not-idle" });
  });

  const handlersFor = Effect.fn("RealtimeVoice.handlersFor")(function* (
    {
      thread,
      policy,
      session,
      loaded,
    }: {
      readonly thread: Selection["thread"];
      readonly policy: Effect.Success<ReturnType<typeof selectPolicy>>;
      readonly session: Effect.Success<ReturnType<typeof loadThread>>["session"];
      readonly loaded: Effect.Success<ReturnType<typeof loadThread>>["loaded"];
    },
    call: LiveCall,
  ) {
    const threadId = thread.id;
    const transcript = yield* VoiceTranscript.make;
    const adoptHandoff = Effect.fn("RealtimeVoice.adoptHandoff")(
      function* (handoff: ProviderAdapter.ProviderAdapterVoiceHandoff) {
        const adopt = transcript.reconcile(
          handoff.text,
          (existing) =>
            orchestrator.adoptVoiceHandoff({
              threadId,
              callId: call.callId,
              providerThread: loaded,
              modelSelection: thread.modelSelection,
              session,
              handoff,
              ...(existing === undefined ? {} : { transcript: existing }),
              isCurrent: () => calls.get(threadId) === call && !call.closing && handoff.isCurrent(),
              matchesPolicy: (current) =>
                current.runtimeMode === policy.runtimeMode &&
                current.interactionMode === policy.interactionMode &&
                current.cwd === policy.cwd &&
                current.approvalPolicy === undefined &&
                current.sandboxPolicy === undefined,
            }),
          (adopted) => adopted !== undefined,
        );
        let adopted = yield* adopt;
        if (adopted === undefined && !call.closing && handoff.isCurrent()) {
          const { runs } = yield* projection.getThreadRecords(threadId, ["runs"], {
            runStatuses: activeRunStatuses,
          });
          const previous = runs.find((run) => run.voiceCallId === call.callId);
          if (previous !== undefined) {
            yield* orchestrator.streamStoredEventsFrom({ threadId }).pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "run.updated" &&
                  event.payload.id === previous.id &&
                  (event.payload.status === "completed" ||
                    event.payload.status === "interrupted" ||
                    event.payload.status === "failed" ||
                    event.payload.status === "cancelled"),
              ),
              Stream.runHead,
              Effect.timeoutOption("3 seconds"),
            );
            adopted = yield* adopt;
          }
        }
        if (adopted === undefined) return false;
        yield* runExecution.startRootRun(adopted);
        yield* Effect.logInfo("voice.handoff.adopted", {
          threadId,
          callId: call.callId,
          runId: adopted.run.id,
          nativeTurnId: handoff.nativeTurnId,
          nativeItemId: handoff.nativeItemId,
        });
        return true;
      },
      (effect) =>
        effect.pipe(
          Effect.catch(() =>
            Effect.logWarning("voice.handoff.failed", {
              threadId,
              callId: call.callId,
            }).pipe(Effect.as(false)),
          ),
        ),
    );

    const persistTranscript = Effect.fn("RealtimeVoice.persistTranscript")(
      function* (segment: Parameters<VoiceInput["persistTranscript"]>[0]) {
        if (calls.get(threadId) !== call) return;
        const text = segment.text.trim().slice(0, 8_000);
        if (text.length === 0) return;
        const key = `${call.callId}:${segment.id}`;
        const commandId = CommandId.make(`command:voice-transcript:${key}`);
        const now = yield* DateTime.now;
        const payload: OrchestrationV2ConversationMessage = {
          id: MessageId.make(`message:voice:${key}`),
          threadId,
          runId: null,
          nodeId: null,
          voiceSource: "conversation",
          createdBy: segment.role === "user" ? "user" : "agent",
          creationSource: "provider",
          role: segment.role,
          text,
          streaming: false,
          attachments: [],
          createdAt: now,
          updatedAt: now,
        };
        const turnItem = {
          id: ids.derive.userTurnItem({ messageId: payload.id }),
          messageId: payload.id,
          voiceSource: "conversation",
          threadId,
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 0,
          status: "completed",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          text,
          attachments: [],
          ...(segment.role === "user"
            ? {
                type: "user_message" as const,
                createdBy: "user" as const,
                creationSource: "provider" as const,
                inputIntent: "turn_start" as const,
              }
            : { type: "assistant_message" as const, streaming: false }),
        } satisfies OrchestrationV2TurnItem;
        const write = eventSink
          .commitCommand({
            commandId,
            commandType: "voice.transcript",
            threadId,
            acceptedAt: now,
            events: [
              {
                id: yield* ids.allocate.event({ threadId, commandId }),
                type: "message.updated",
                threadId,
                providerInstanceId: session.instanceId,
                occurredAt: now,
                payload,
              },
              {
                id: yield* ids.allocate.event({ threadId, commandId }),
                type: "turn-item.updated",
                threadId,
                providerInstanceId: session.instanceId,
                occurredAt: now,
                payload: turnItem,
              },
            ],
            effects: [],
          })
          .pipe(
            Effect.map(({ committed }) =>
              committed ? { messageId: payload.id, turnItemId: turnItem.id } : undefined,
            ),
          );
        if (segment.role === "user") yield* transcript.persist(text, write);
        else yield* write;
      },
      (effect) =>
        effect.pipe(
          Effect.catch(() =>
            Effect.logWarning("voice.transcript.failed", {
              threadId,
              callId: call.callId,
            }),
          ),
        ),
    );
    return { adoptHandoff, persistTranscript, reconcileUserTranscript: transcript.reconcile };
  });

  const start = Effect.fn("RealtimeVoice.start")(
    function* ({ threadId, callId, offer, language }: VoiceStartInput) {
      let phase = "selection";
      let providerSessionId: ProviderSessionId | undefined;
      const attempt = Effect.gen(function* () {
        const active = calls.get(threadId);
        if (active !== undefined) {
          if (active.callId === callId && active.started !== undefined) {
            return startResult(callId, active.started);
          }
          return yield* new VoiceOperationError({ reason: "already-started" });
        }
        const expiry = cancelledAttempts.get(attemptKey({ threadId, callId }));
        if (expiry !== undefined && expiry > (yield* Clock.currentTimeMillis)) {
          return yield* new VoiceOperationError({ reason: "signaling" });
        }
        const selection = yield* selectThread(threadId);
        const { thread, providerThread } = selection;
        phase = "policy";
        const policy = yield* selectPolicy(selection);
        phase = "load";
        const sessionId =
          providerThread.providerSessionId ??
          ids.derive.providerSession({ providerInstanceId: thread.modelSelection.instanceId });
        providerSessionId = sessionId;
        const { session, loaded } = yield* loadThread(selection, policy, sessionId);
        phase = "reservation";
        yield* ensureStillIdle(threadId, providerThread.id);

        return yield* Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const scope = yield* Scope.fork(layerScope);
            const terminal = yield* Deferred.make<"closed" | "error">();
            const call: LiveCall = {
              callId,
              scope,
              terminal,
              closing: false,
              subscribers: 0,
              leaseRevision: 0,
            };
            calls.set(threadId, call);
            const started = yield* restore(
              Effect.gen(function* () {
                const voice = yield* sessions.reserveVoiceThread({
                  threadId,
                  providerThread: loaded,
                  providerSessionId: sessionId,
                });
                if (
                  providerThread.providerSessionId !== loaded.providerSessionId ||
                  providerThread.status !== loaded.status
                ) {
                  yield* eventSink
                    .writeIfProviderThreadUnchanged({
                      expected: providerThread,
                      events: [
                        {
                          id: yield* ids.allocate
                            .event({ threadId })
                            .pipe(Effect.mapError(loadError)),
                          type: "provider-thread.updated",
                          threadId,
                          driver: loaded.driver,
                          providerInstanceId: session.instanceId,
                          occurredAt: yield* DateTime.now,
                          payload: loaded,
                        },
                      ],
                    })
                    .pipe(
                      Effect.mapError(loadError),
                      Effect.flatMap(({ committed }) =>
                        committed
                          ? Effect.void
                          : Effect.fail(new VoiceOperationError({ reason: "not-idle" })),
                      ),
                    );
                }
                phase = "signaling";
                return yield* voice
                  .start({
                    callId: call.callId,
                    providerThread: loaded,
                    runtimePolicy: policy,
                    ...(offer === undefined ? {} : { offer }),
                    ...(language === undefined ? {} : { language }),
                    ...(yield* handlersFor({ thread, policy, session, loaded }, call)),
                  })
                  .pipe(
                    Effect.mapError((error) =>
                      error._tag === "VoiceOperationError"
                        ? error
                        : new VoiceOperationError({ reason: "signaling" }),
                    ),
                  );
              }).pipe(Effect.provideService(Scope.Scope, scope)),
            ).pipe(
              Effect.onError((cause) => finish(threadId, call, "error", Exit.failCause(cause))),
            );
            call.started = started;
            yield* expireWhenUnobserved(threadId, call);
            yield* started.awaitTerminal.pipe(
              Effect.flatMap((status) => locks.withLock(threadId, finish(threadId, call, status))),
              Effect.interruptible,
              Effect.forkIn(layerScope),
            );
            yield* Effect.logInfo("voice.call", {
              threadId,
              callId: call.callId,
              status: "started",
            });
            return startResult(call.callId, started);
          }),
        );
      });
      return yield* attempt.pipe(
        // Holds the session open until the call has started.
        Effect.scoped,
        Effect.tapError(({ reason }) =>
          Effect.logWarning("voice.start.failed", {
            threadId,
            providerSessionId,
            callId,
            phase,
            reason,
          }),
        ),
      );
    },
    (effect, { threadId }) =>
      locks.withLock(
        threadId,
        effect.pipe(
          Effect.timeoutOrElse({
            duration: "30 seconds",
            orElse: () => Effect.fail(new VoiceOperationError({ reason: "signaling" })),
          }),
        ),
      ),
  );

  const stop = Effect.fn("RealtimeVoice.stop")(
    function* (input: VoiceCallInput) {
      const call = calls.get(input.threadId);
      if (call?.callId === input.callId) yield* finish(input.threadId, call, "closed");
      else yield* rememberCancellation(input);
    },
    (effect, { threadId }) => locks.withLock(threadId, effect),
  );

  const openAudio = Effect.fn("RealtimeVoice.openAudio")(function* ({
    threadId,
    callId,
  }: VoiceCallInput) {
    const call = calls.get(threadId);
    const audio = call?.started?.audio;
    if (call?.callId !== callId || audio === undefined || call.closing) {
      return yield* new VoiceOperationError({ reason: "unavailable" });
    }
    yield* observe(threadId, call);
    return { ...audio, ended: Effect.asVoid(Deferred.await(call.terminal)) };
  });

  return RealtimeVoice.of({
    start,
    stop,
    openAudio,
    subscribe: ({ threadId, callId }) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const call = calls.get(threadId);
          if (call?.callId !== callId || call.started === undefined || call.closing) {
            return Stream.succeed({ status: "closed" } as const);
          }
          yield* observe(threadId, call);
          return Stream.concat(
            Stream.succeed({ status: "started" } as const),
            Stream.fromEffect(
              Deferred.await(call.terminal).pipe(Effect.map((status) => ({ status }))),
            ),
          );
        }),
      ),
  });
});

export const layer = Layer.effect(RealtimeVoice, make);
