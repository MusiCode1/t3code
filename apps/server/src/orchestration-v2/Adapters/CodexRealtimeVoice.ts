import { ProviderDriverKind } from "@t3tools/contracts";
import type { CodexAppServerClient } from "effect-codex-app-server/client";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";

export const ENABLE_CODEX_REALTIME_VOICE_ENV = "T3CODE_EXPERIMENTAL_CODEX_VOICE";

interface PendingCall {
  readonly answer: Deferred.Deferred<string>;
  readonly terminal: Deferred.Deferred<"closed" | "error">;
  readonly closed: Deferred.Deferred<void>;
  readonly input?: Parameters<ProviderAdapter.ProviderAdapterV2RealtimeVoice["start"]>[0];
  nextTranscriptSequence: number;
}

const protocolError = (detail: string) =>
  new ProviderAdapter.ProviderAdapterProtocolError({
    driver: ProviderDriverKind.make("codex"),
    detail,
  });

export const register = Effect.fn("CodexRealtimeVoice.register")(function* (
  client: CodexAppServerClient["Service"],
) {
  const calls = new Map<string, PendingCall>();
  const finish = Effect.fn("CodexRealtimeVoice.finish")(function* (
    threadId: string,
    status: "closed" | "error",
  ) {
    const call = calls.get(threadId);
    if (call === undefined) return;
    yield* Deferred.succeed(call.terminal, status);
    if (status === "closed") {
      yield* Deferred.succeed(call.closed, undefined);
      calls.delete(threadId);
    }
    yield* Effect.logInfo("codex.voice.transport", { threadId, status });
  });

  yield* client.handleServerNotification("thread/realtime/sdp", ({ threadId, sdp }) =>
    Effect.suspend(() => {
      const call = calls.get(threadId);
      return call === undefined
        ? Effect.void
        : Deferred.succeed(call.answer, sdp).pipe(Effect.asVoid);
    }),
  );
  yield* client.handleServerNotification("thread/realtime/started", ({ threadId }) =>
    Effect.suspend(() =>
      calls.has(threadId)
        ? Effect.logInfo("codex.voice.transport", { threadId, status: "started" })
        : Effect.void,
    ),
  );
  yield* client.handleServerNotification("thread/realtime/error", ({ threadId }) =>
    finish(threadId, "error"),
  );
  yield* client.handleServerNotification("thread/realtime/closed", ({ threadId }) =>
    finish(threadId, "closed"),
  );

  yield* client.handleServerNotification("thread/realtime/item/completed", ({ threadId, item }) =>
    Effect.gen(function* () {
      if (item.type !== "transcriptSegment") return;
      const call = calls.get(threadId);
      // Codex 0.167.0 sends every final utterance both as a segment here and as
      // `transcript/done` below. Segments sometimes split one sentence in two, so only
      // the ordered source is saved; this one is logged for measurement.
      yield* Effect.logInfo("codex.voice.transcript-final", {
        threadId,
        source: "segment",
        role: item.role,
        active: call?.input !== undefined,
      });
    }),
  );
  yield* client.handleServerNotification(
    "thread/realtime/transcript/done",
    ({ threadId, role, text }) =>
      Effect.gen(function* () {
        if (role !== "user" && role !== "assistant") return;
        const call = calls.get(threadId);
        yield* Effect.logInfo("codex.voice.transcript-final", {
          threadId,
          source: "ordered",
          role,
          active: call?.input !== undefined,
        });
        if (call?.input === undefined) return;
        yield* call.input.persistTranscript({
          id: `ordered:${call.nextTranscriptSequence++}`,
          role,
          text,
        });
      }),
  );

  const stop = Effect.fn("CodexRealtimeVoice.stop")(function* (
    threadId: string,
    call: PendingCall,
  ) {
    if (calls.get(threadId) !== call) return;
    yield* client.raw.request("thread/realtime/stop", { threadId }).pipe(
      Effect.timeout("5 seconds"),
      Effect.matchEffect({
        onFailure: () =>
          Effect.logWarning("codex.voice.transport", { threadId, status: "stop-unconfirmed" }),
        onSuccess: () =>
          Effect.logInfo("codex.voice.transport", { threadId, status: "stop-acknowledged" }),
      }),
    );
    // Notifications carry only the thread id. Wait for close before accepting another offer.
    yield* Deferred.await(call.closed).pipe(Effect.timeout("3 seconds"), Effect.ignore);
  });

  const start = Effect.fn("CodexRealtimeVoice.start")(function* (
    threadId: string,
    offer: string,
    input?: Parameters<ProviderAdapter.ProviderAdapterV2RealtimeVoice["start"]>[0],
  ): Effect.fn.Return<
    ProviderAdapter.ProviderAdapterV2RealtimeVoiceCall,
    ProviderAdapter.ProviderAdapterV2Error,
    Scope.Scope
  > {
    const call: PendingCall = {
      answer: yield* Deferred.make<string>(),
      terminal: yield* Deferred.make<"closed" | "error">(),
      closed: yield* Deferred.make<void>(),
      ...(input === undefined ? {} : { input }),
      nextTranscriptSequence: 0,
    };
    yield* Effect.acquireRelease(
      Effect.suspend(() => {
        if (calls.has(threadId)) {
          return Effect.fail(protocolError("Wait for the previous Codex voice call to close."));
        }
        calls.set(threadId, call);
        return Effect.void;
      }),
      () => stop(threadId, call),
    );

    const termination = Effect.raceFirst(
      Deferred.await(call.terminal),
      client.awaitTermination.pipe(Effect.orElseSucceed(() => "error" as const)),
    );
    const answer = yield* Effect.raceFirst(
      client.raw
        .request("thread/realtime/start", {
          threadId,
          transport: { type: "webrtc", sdp: offer },
          outputModality: "audio",
          version: "v3",
        })
        .pipe(
          Effect.andThen(Deferred.await(call.answer)),
          Effect.timeout("20 seconds"),
          Effect.mapError(() => protocolError("Codex did not complete voice signaling.")),
        ),
      termination.pipe(
        Effect.flatMap(() =>
          Effect.fail(protocolError("Codex voice transport closed during signaling.")),
        ),
      ),
    );
    yield* Effect.logInfo("codex.voice.transport", { threadId, status: "answer-received" });
    return { answer, awaitTerminal: termination };
  });

  return {
    start,
    isActive: (threadId: string) => calls.has(threadId),
    inputFor: (threadId: string) => calls.get(threadId)?.input,
    closeForPolicyChange: (threadId: string) =>
      Effect.suspend(() => {
        const call = calls.get(threadId);
        return call === undefined
          ? Effect.succeed(true)
          : stop(threadId, call).pipe(Effect.andThen(Deferred.isDone(call.closed)));
      }),
  };
});
