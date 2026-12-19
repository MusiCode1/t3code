import {
  type OrchestrationV2ProviderThread,
  type ProviderSessionId,
  type ProviderThreadId,
  type ThreadId,
  VoiceOperationError,
} from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type { ProviderSessionActivityError } from "./ProviderSessionManager.ts";

type Runtime = ProviderAdapter.ProviderAdapterSessionRuntime;
interface VoiceThread {
  readonly threadId: ThreadId;
  readonly providerSessionId: ProviderSessionId;
  readonly providerThread: OrchestrationV2ProviderThread;
}

interface SessionAccess {
  readonly withAttachment: <A, E, R>(
    input: VoiceThread,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
  readonly lookup: (input: VoiceThread) => Effect.Effect<
    | {
        readonly runtime: Runtime;
        readonly loaded: OrchestrationV2ProviderThread | undefined;
        readonly attached: boolean;
      }
    | undefined
  >;
  readonly sameThread: (
    a: OrchestrationV2ProviderThread,
    b: OrchestrationV2ProviderThread,
  ) => boolean;
  readonly busyTurnPrefix: (id: ProviderThreadId) => string;
  readonly busyTurnKey: (id: ProviderThreadId, ordinal: number) => string;
  readonly markBusy: (
    session: ProviderSessionId,
    key: string,
    runtime: Runtime,
    onlyIfIdleThread?: ProviderThreadId,
  ) => Effect.Effect<boolean, ProviderSessionActivityError>;
  readonly releaseBusyKey: (
    session: ProviderSessionId,
    thread: ProviderThreadId,
    key: string,
    runtime: Runtime,
  ) => Effect.Effect<void, ProviderSessionActivityError>;
  readonly holdThreadLoaded: (input: VoiceThread) => Effect.Effect<void>;
}

export function makeVoiceReservation({
  withAttachment,
  lookup,
  sameThread,
  busyTurnPrefix,
  busyTurnKey,
  markBusy,
  releaseBusyKey,
  holdThreadLoaded,
}: SessionAccess) {
  return Effect.fn("ProviderSessionManager.reserveVoiceThread")(function* (input: VoiceThread) {
    const { providerSessionId, providerThread, threadId } = input;
    // A voice lease participates in idle accounting without becoming a projected turn.
    const turnKey = `${busyTurnPrefix(providerThread.id)}voice`;
    return yield* Effect.acquireRelease(
      withAttachment(
        input,
        Effect.gen(function* () {
          const entry = yield* lookup(input);
          const voice = entry?.runtime.realtimeVoice;
          if (entry === undefined || voice === undefined) {
            return yield* new VoiceOperationError({ reason: "unavailable" });
          }
          const loaded = entry.loaded;
          if (loaded === undefined || !entry.attached || !sameThread(loaded, providerThread)) {
            return yield* new VoiceOperationError({ reason: "not-loaded" });
          }
          const marked = yield* markBusy(
            providerSessionId,
            turnKey,
            entry.runtime,
            providerThread.id,
          ).pipe(Effect.mapError((cause) => VoiceOperationError.withCause("not-idle", cause)));
          if (!marked) return yield* new VoiceOperationError({ reason: "not-idle" });
          yield* holdThreadLoaded(input);
          return { voice, runtime: entry.runtime };
        }),
      ),
      ({ runtime }) =>
        releaseBusyKey(providerSessionId, providerThread.id, turnKey, runtime).pipe(Effect.ignore),
    ).pipe(
      Effect.map(({ voice, runtime }): ProviderAdapter.ProviderAdapterRealtimeVoice => ({
        start: (voiceInput) =>
          voice.start({
            ...voiceInput,
            adoptHandoff: (handoff) =>
              voiceInput.adoptHandoff({
                ...handoff,
                register: (turnInput) => {
                  const busy = busyTurnKey(providerThread.id, turnInput.runOrdinal);
                  return Effect.acquireUseRelease(
                    markBusy(providerSessionId, busy, runtime).pipe(
                      Effect.flatMap((marked) =>
                        marked
                          ? Effect.void
                          : Effect.fail("The voice runtime is no longer available."),
                      ),
                      Effect.mapError(
                        (cause) =>
                          new ProviderAdapter.ProviderAdapterTurnStartError({
                            driver: runtime.driver,
                            threadId,
                            providerThreadId: providerThread.id,
                            runId: turnInput.runId,
                            cause,
                          }),
                      ),
                    ),
                    () => handoff.register(turnInput),
                    (_, exit) =>
                      Exit.isFailure(exit)
                        ? releaseBusyKey(providerSessionId, providerThread.id, busy, runtime).pipe(
                            Effect.ignore,
                          )
                        : Effect.void,
                  );
                },
              }),
          }),
      })),
    );
  });
}
