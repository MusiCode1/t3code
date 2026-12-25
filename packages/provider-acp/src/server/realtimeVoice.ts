import { type ProviderDriverKind, VoiceOperationError } from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";

/** Starts a provider's call on a conversation that no ACP process holds. */
export type AcpRealtimeVoice = (input: {
  readonly sessionId: string;
  readonly cwd: string;
  readonly processEnvironment?: NodeJS.ProcessEnv | undefined;
  readonly call: Parameters<ProviderAdapter.ProviderAdapterRealtimeVoice["start"]>[0];
}) => Effect.Effect<
  ProviderAdapter.ProviderAdapterRealtimeVoiceCall,
  VoiceOperationError,
  Scope.Scope
>;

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
