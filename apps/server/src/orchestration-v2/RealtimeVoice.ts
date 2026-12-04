import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import {
  type ThreadId,
  type VoiceCallEvent,
  type VoiceCallInput,
  VoiceOperationError,
  type VoiceStartInput,
  type VoiceStartResult,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { ENABLE_CODEX_REALTIME_VOICE_ENV } from "./Adapters/CodexRealtimeVoice.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";

interface LiveCall {
  readonly callId: string;
  readonly scope: Scope.Closeable;
  readonly terminal: Deferred.Deferred<"closed" | "error">;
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
  }
>()("t3/orchestration-v2/RealtimeVoice") {}

export const unavailable = RealtimeVoice.of({
  start: Effect.fn("RealtimeVoice.unavailable.start")(() =>
    Effect.fail(new VoiceOperationError({ reason: "unavailable" })),
  ),
  stop: Effect.fn("RealtimeVoice.unavailable.stop")(() => Effect.void),
  subscribe: () => Stream.succeed({ status: "closed" }),
});

const activeRunStatuses = ["preparing", "starting", "running", "waiting"] as const;

const make = Effect.gen(function* () {
  const projection = yield* ProjectionStore.ProjectionStoreV2;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const enabled = (yield* HostProcess.Environment)[ENABLE_CODEX_REALTIME_VOICE_ENV] === "1";
  const layerScope = yield* Effect.scope;
  const locks = yield* KeyedLock.make<ThreadId>();
  const calls = new Map<ThreadId, LiveCall>();

  const finish = Effect.fn("RealtimeVoice.finish")(function* (
    threadId: ThreadId,
    call: LiveCall,
    status: "closed" | "error",
  ) {
    if (calls.get(threadId) !== call) return;
    yield* Scope.close(call.scope, Exit.void);
    calls.delete(threadId);
    yield* Deferred.succeed(call.terminal, status);
    yield* Effect.logInfo("voice.call", { threadId, callId: call.callId, status });
  });

  const start = Effect.fn("RealtimeVoice.start")(
    function* ({ threadId, offer }: VoiceStartInput) {
      if (!enabled) return yield* new VoiceOperationError({ reason: "unavailable" });
      if (calls.has(threadId)) return yield* new VoiceOperationError({ reason: "already-started" });
      const { thread, providerThreads, runs } = yield* projection
        .getThreadRecords(threadId, ["providerThreads", "runs"], { runStatuses: activeRunStatuses })
        .pipe(Effect.mapError(() => new VoiceOperationError({ reason: "unavailable" })));
      if (thread.archivedAt !== null || thread.deletedAt !== null) {
        return yield* new VoiceOperationError({ reason: "unavailable" });
      }
      const providerThread = providerThreads.find(
        (provider) => provider.id === thread.activeProviderThreadId,
      );
      if (providerThread?.driver !== "codex") {
        return yield* new VoiceOperationError({ reason: "unavailable" });
      }
      if (runs.length > 0 || providerThread.status === "active") {
        return yield* new VoiceOperationError({ reason: "not-idle" });
      }
      if (
        providerThread.status !== "idle" ||
        providerThread.providerSessionId === null ||
        providerThread.nativeThreadRef === null
      ) {
        return yield* new VoiceOperationError({ reason: "not-loaded" });
      }
      const providerSessionId = providerThread.providerSessionId;

      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const scope = yield* Scope.fork(layerScope);
          const terminal = yield* Deferred.make<"closed" | "error">();
          const call = { callId: yield* randomUuidV4, scope, terminal };
          const started = yield* restore(
            Effect.gen(function* () {
              const voice = yield* sessions.reserveVoiceThread({
                threadId,
                providerThread,
                providerSessionId,
              });
              return yield* voice
                .start({ providerThread, offer })
                .pipe(Effect.mapError(() => new VoiceOperationError({ reason: "signaling" })));
            }).pipe(Effect.provideService(Scope.Scope, scope)),
          ).pipe(
            Effect.onExit((exit) =>
              Exit.isFailure(exit) ? Scope.close(scope, exit) : Effect.void,
            ),
          );
          calls.set(threadId, call);
          yield* started.awaitTerminal.pipe(
            Effect.flatMap((status) => locks.withLock(threadId, finish(threadId, call, status))),
            Effect.interruptible,
            Effect.forkIn(layerScope),
          );
          yield* Effect.logInfo("voice.call", { threadId, callId: call.callId, status: "started" });
          return { callId: call.callId, answer: started.answer };
        }),
      );
    },
    (effect, { threadId }) => locks.withLock(threadId, effect),
  );

  const stop = Effect.fn("RealtimeVoice.stop")(
    function* ({ threadId, callId }: VoiceCallInput) {
      const call = calls.get(threadId);
      if (call?.callId === callId) yield* Effect.uninterruptible(finish(threadId, call, "closed"));
    },
    (effect, { threadId }) => locks.withLock(threadId, effect),
  );

  return RealtimeVoice.of({
    start,
    stop,
    subscribe: ({ threadId, callId }) =>
      Stream.unwrap(
        Effect.sync(() => {
          const call = calls.get(threadId);
          if (call?.callId !== callId) return Stream.succeed({ status: "closed" } as const);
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
