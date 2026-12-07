import { ProviderDriverKind, VoiceOperationError } from "@t3tools/contracts";
import type { CodexAppServerClient } from "effect-codex-app-server/client";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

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

const responsePolicy =
  "Speak only when the user addresses you in this voice conversation, or when answering a request they made by voice. " +
  "Do not greet proactively, narrate background activity, or speak responses to unrelated typed messages. " +
  "Use the language the user speaks. Delegate work requiring Codex tools to the backing agent and use its result to answer the voice request.";

function voicePrompt(language: string | undefined) {
  return language === undefined
    ? responsePolicy
    : `${responsePolicy} Before the user's spoken language is clear, use the app language (${language}).`;
}

export const register = Effect.fn("CodexRealtimeVoice.register")(function* (
  client: CodexAppServerClient["Service"],
) {
  const calls = new Map<string, PendingCall>();
  const logVoiceEvent = (threadId: string, method: string, itemType?: string) =>
    calls.has(threadId)
      ? Effect.logInfo("codex.voice.handoff", { threadId, method, itemType })
      : Effect.void;
  yield* client.handleServerNotification("turn/started", ({ threadId }) =>
    logVoiceEvent(threadId, "turn/started"),
  );
  yield* client.handleServerNotification("turn/completed", ({ threadId }) =>
    logVoiceEvent(threadId, "turn/completed"),
  );
  yield* client.handleServerNotification("item/started", ({ threadId, item }) =>
    logVoiceEvent(threadId, "item/started", item.type),
  );
  yield* client.handleServerNotification("item/completed", ({ threadId, item }) =>
    logVoiceEvent(threadId, "item/completed", item.type),
  );

  const voiceSettings = new Map<string, Deferred.Deferred<void>>();
  const confirmsVoicePolicy = Schema.is(
    Schema.Struct({
      approvalPolicy: Schema.Literal("untrusted"),
      approvalsReviewer: Schema.Literal("user"),
      sandbox: Schema.Struct({ type: Schema.Literal("readOnly") }),
    }),
  );

  const prepareVoicePolicy = Effect.fn("CodexRealtimeVoice.prepareVoicePolicy")(
    function* <E>(threadId: string, readPolicy: Effect.Effect<unknown, E>) {
      const current = yield* readPolicy;
      if (confirmsVoicePolicy(current)) return;
      const ready = yield* Deferred.make<void>();
      voiceSettings.set(threadId, ready);
      yield* client.raw
        .request("thread/settings/update", {
          threadId,
          approvalPolicy: "untrusted",
          approvalsReviewer: "user",
          sandboxPolicy: { type: "readOnly" },
        })
        .pipe(
          Effect.andThen(Deferred.await(ready)),
          Effect.timeout("4 seconds"),
          Effect.ensuring(Effect.sync(() => voiceSettings.delete(threadId))),
        );
    },
    Effect.mapError(() => new VoiceOperationError({ reason: "runtime-policy" })),
  );

  yield* client.handleServerNotification("thread/settings/updated", (payload) =>
    Effect.suspend(() => {
      const pending = voiceSettings.get(payload.threadId);
      const settings = payload.threadSettings;
      return pending !== undefined &&
        confirmsVoicePolicy({
          ...settings,
          sandbox: settings.sandboxPolicy,
        })
        ? Deferred.succeed(pending, undefined).pipe(Effect.asVoid)
        : Effect.void;
    }),
  );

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
          ...(input === undefined
            ? {}
            : {
                prompt: voicePrompt(input.language),
                delegationAckFiller: false,
              }),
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
    prepareVoicePolicy,
    logVoiceEvent,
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

// JSON-RPC keeps audio signaling and transcript messages on realtime methods.
// Preserve their metadata while withholding their payload.
export function redactProtocolEvent<
  T extends { readonly stage: string; readonly payload: unknown },
>(event: T) {
  if (
    event.stage !== "decoded" ||
    typeof event.payload !== "object" ||
    event.payload === null ||
    !("method" in event.payload) ||
    typeof event.payload.method !== "string" ||
    !event.payload.method.startsWith("thread/realtime/")
  )
    return event;
  return { ...event, payload: { method: event.payload.method } };
}

// Codex carries delegated speech and the transcript tail in ordinary turn items.
export const isPrivateText = (text: string) => text.includes("<realtime_delegation>");
