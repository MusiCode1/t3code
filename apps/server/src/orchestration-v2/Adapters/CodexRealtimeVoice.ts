import type { ProviderTurnId } from "@t3tools/contracts/baseSchemas";
import { VoiceOperationError } from "@t3tools/contracts/voice";
import type { IdAllocatorV2Derive } from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { CodexAppServerClient } from "effect-codex-app-server/client";
import type * as CodexSchema from "effect-codex-app-server/schema";
import * as Clock from "effect/Clock";
import type * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { CODEX_DRIVER_KIND as driver } from "./CodexAdapterSupport.ts";
import { handoffEvidence } from "./CodexVoiceTurnGate.ts";

type VoiceInput = Parameters<ProviderAdapter.ProviderAdapterRealtimeVoice["start"]>[0];
type RuntimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy;
type TurnInput = ProviderAdapter.ProviderAdapterTurnInput;

interface RootContext {
  readonly projectionThreadId: TurnInput["threadId"];
  readonly projectionRunId: TurnInput["runId"] | null;
  readonly rootNodeId: TurnInput["rootNodeId"];
  readonly providerThread: TurnInput["providerThread"];
  readonly providerTurnId: ProviderTurnId;
  readonly subagent: object | null;
  voiceInputItems?: Set<string>;
}

interface ItemPosition {
  readonly ordinal: number;
  readonly startedAt: DateTime.Utc;
}

function handoffEvents(
  context: RootContext,
  runId: TurnInput["runId"],
  item: { readonly id: string; readonly text: string },
  { ordinal, startedAt }: ItemPosition,
  { messageId, turnItemId }: ProviderAdapter.VoiceTranscriptIdentity,
): readonly [ProviderAdapter.ProviderAdapterEvent, ProviderAdapter.ProviderAdapterEvent] {
  const common = {
    threadId: context.projectionThreadId,
    runId,
    nodeId: context.rootNodeId,
    createdBy: "user" as const,
    creationSource: "provider" as const,
    text: item.text,
    attachments: [],
    voiceSource: "handoff" as const,
    updatedAt: startedAt,
  };
  return [
    {
      type: "message.updated",
      driver,
      message: { ...common, id: messageId, role: "user", streaming: false, createdAt: startedAt },
    },
    {
      type: "turn_item.updated",
      driver,
      turnItem: {
        ...common,
        id: turnItemId,
        type: "user_message",
        inputIntent: "steer",
        messageId,
        providerThreadId: context.providerThread.id,
        providerTurnId: context.providerTurnId,
        nativeItemRef: { driver, nativeId: item.id, strength: "strong" },
        parentItemId: null,
        ordinal,
        status: "completed",
        title: null,
        startedAt,
        completedAt: startedAt,
      },
    },
  ];
}

export function makeRootInputEmitter<C extends RootContext>(deps: {
  readonly voice: { readonly inputFor: (threadId: string) => VoiceInput | undefined } | undefined;
  readonly userMessageText: (content: ReadonlyArray<CodexSchema.V2UserInput>) => string;
  readonly resolveItemPosition: (
    context: C,
    id: string,
    startedAt?: DateTime.Utc,
  ) => Effect.Effect<ItemPosition>;
  readonly derive: Pick<
    IdAllocatorV2Derive,
    "messageFromProviderItem" | "turnItemFromProviderItem"
  >;
  readonly emitProviderEvent: (event: ProviderAdapter.ProviderAdapterEvent) => Effect.Effect<void>;
}) {
  // Both item notifications share the adapter's event span and may describe the same input.
  return Effect.fnUntraced(function* (
    context: C,
    item: Extract<CodexSchema.V2ThreadItem, { type: "userMessage" }>,
    nativeStartedAt?: DateTime.Utc,
  ) {
    const threadId = context.providerThread.nativeThreadRef?.nativeId;
    const runId = context.projectionRunId;
    if (context.subagent !== null || runId === null || threadId == null) return;
    if (context.voiceInputItems === undefined && deps.voice?.inputFor(threadId) === undefined)
      return;
    if (context.voiceInputItems?.has(item.id)) return;
    const handoff = handoffEvidence(item, deps.userMessageText);
    if (!handoff) return;
    const position = yield* deps.resolveItemPosition(context, item.id, nativeStartedAt);
    const write = Effect.fnUntraced(function* (existing?: ProviderAdapter.VoiceTranscriptIdentity) {
      const ref = { driver, nativeItemId: item.id };
      const [message, turnItem] = handoffEvents(
        context,
        runId,
        handoff,
        position,
        existing ?? {
          messageId: deps.derive.messageFromProviderItem(ref),
          turnItemId: deps.derive.turnItemFromProviderItem(ref),
        },
      );
      yield* deps.emitProviderEvent(message);
      yield* deps.emitProviderEvent(turnItem);
    });
    const reconcile = deps.voice?.inputFor(threadId)?.reconcileUserTranscript;
    yield* reconcile ? reconcile(handoff.text, write, () => true) : write();
    (context.voiceInputItems ??= new Set()).add(item.id);
  });
}

export function policyChanged(current: RuntimePolicy, next: RuntimePolicy) {
  return (
    next.runtimeMode !== current.runtimeMode ||
    next.interactionMode !== current.interactionMode ||
    !Equal.equals(next.approvalPolicy, current.approvalPolicy) ||
    !Equal.equals(next.sandboxPolicy, current.sandboxPolicy) ||
    next.cwd !== current.cwd
  );
}

export interface CodexVoiceThreadPolicy {
  readonly approvalPolicy: CodexSchema.V2AskForApproval;
  readonly approvalsReviewer: CodexSchema.V2ApprovalsReviewer;
  readonly sandboxPolicy: CodexSchema.V2SandboxPolicy;
}

interface VoiceSession<InitError, ReadError> {
  readonly getNativeThreadId: (
    thread: VoiceInput["providerThread"],
  ) => Effect.Effect<string, ProviderAdapter.ProviderAdapterError>;
  readonly ensureInitialized: Effect.Effect<void, InitError>;
  readonly permissions: (policy: RuntimePolicy) => Effect.Effect<
    {
      readonly approvalPolicy: CodexSchema.V2AskForApproval | null;
      readonly approvalsReviewer: CodexSchema.V2ApprovalsReviewer;
      readonly sandboxPolicy: CodexSchema.V2SandboxPolicy | null;
    },
    Schema.SchemaError
  >;
  readonly defaults: (mode: RuntimePolicy["runtimeMode"]) => CodexVoiceThreadPolicy;
  readonly readPolicy: (threadId: string) => Effect.Effect<unknown, ReadError>;
  readonly clearApprovals: (threadId: string) => void;
  readonly findActiveTurn: (threadId: string) => Effect.Effect<object | undefined>;
}

interface PendingCall {
  readonly answer: Deferred.Deferred<string>;
  readonly terminal: Deferred.Deferred<"closed" | "error">;
  readonly closed: Deferred.Deferred<void>;
  readonly input?: VoiceInput;
  stopping?: Deferred.Deferred<void>;
  answerSdp?: string;
  nextTranscriptSequence: number;
}

interface RecentStop {
  readonly expiresAt: number;
  readonly answerSdp: string | undefined;
  awaitingClose: boolean;
}

const lateNotificationWindowMs = 15_000;

const protocolError = (detail: string) =>
  new ProviderAdapter.ProviderAdapterProtocolError({
    driver,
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
  const recentStops = new Map<string, RecentStop[]>();
  const currentStops = (threadId: string, now: number) => {
    const stops = recentStops.get(threadId)?.filter((stop) => stop.expiresAt > now) ?? [];
    if (stops.length === 0) recentStops.delete(threadId);
    else recentStops.set(threadId, stops);
    return stops;
  };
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

  const voiceSettings = new Map<
    string,
    { readonly ready: Deferred.Deferred<void>; readonly target: CodexVoiceThreadPolicy }
  >();
  const readsAsPolicy = Schema.is(
    Schema.Struct({
      approvalPolicy: Schema.Unknown,
      approvalsReviewer: Schema.String,
      sandbox: Schema.Struct({ type: Schema.String }),
    }),
  );
  // Codex may echo a granular approval policy with extra defaults, so objects match by kind.
  const matchesVoicePolicy = (current: unknown, target: CodexVoiceThreadPolicy) =>
    readsAsPolicy(current) &&
    current.approvalsReviewer === target.approvalsReviewer &&
    current.sandbox.type === target.sandboxPolicy.type &&
    (typeof target.approvalPolicy === "string"
      ? current.approvalPolicy === target.approvalPolicy
      : typeof current.approvalPolicy === "object" && current.approvalPolicy !== null);

  // Voice-started turns use the native thread's settings, so they must match the T3 thread's mode.
  const prepareVoicePolicy = Effect.fn("CodexRealtimeVoice.prepareVoicePolicy")(
    function* <E>(
      threadId: string,
      readPolicy: Effect.Effect<unknown, E>,
      target: CodexVoiceThreadPolicy,
    ) {
      const current = yield* readPolicy;
      if (matchesVoicePolicy(current, target)) return;
      const ready = yield* Deferred.make<void>();
      voiceSettings.set(threadId, { ready, target });
      yield* client.raw
        .request("thread/settings/update", {
          threadId,
          approvalPolicy: target.approvalPolicy,
          approvalsReviewer: target.approvalsReviewer,
          sandboxPolicy: target.sandboxPolicy,
        })
        .pipe(
          Effect.andThen(Deferred.await(ready)),
          Effect.timeout("4 seconds"),
          Effect.ensuring(Effect.sync(() => voiceSettings.delete(threadId))),
        );
    },
    Effect.mapError((cause) => VoiceOperationError.withCause("runtime-policy", cause)),
  );

  yield* client.handleServerNotification("thread/settings/updated", (payload) =>
    Effect.suspend(() => {
      const pending = voiceSettings.get(payload.threadId);
      const settings = payload.threadSettings;
      return pending !== undefined &&
        matchesVoicePolicy({ ...settings, sandbox: settings.sandboxPolicy }, pending.target)
        ? Deferred.succeed(pending.ready, undefined).pipe(Effect.asVoid)
        : Effect.void;
    }),
  );

  const finish = Effect.fn("CodexRealtimeVoice.finish")(function* (
    threadId: string,
    status: "closed" | "error",
  ) {
    const stops = currentStops(threadId, yield* Clock.currentTimeMillis);
    if (status === "closed") {
      const earlier = stops.find((stop) => stop.awaitingClose);
      if (earlier !== undefined) {
        earlier.awaitingClose = false;
        yield* Effect.logInfo("codex.voice.transport", { threadId, status: "late-close" });
        return;
      }
    } else if (stops.length > 0) {
      // The protocol sends no session ID with errors. ICE or the offer deadline can end this call.
      yield* Effect.logInfo("codex.voice.transport", { threadId, status: "ambiguous-error" });
      return;
    }

    const call = calls.get(threadId);
    if (call === undefined) return;
    if (status === "closed") {
      calls.delete(threadId);
      yield* Deferred.succeed(call.closed, undefined);
    }
    yield* Deferred.succeed(call.terminal, status);
    yield* Effect.logInfo("codex.voice.transport", { threadId, status });
  });

  yield* client.handleServerNotification("thread/realtime/sdp", ({ threadId, sdp }) =>
    Effect.gen(function* () {
      const stops = currentStops(threadId, yield* Clock.currentTimeMillis);
      const call = calls.get(threadId);
      if (
        call === undefined ||
        call.answerSdp !== undefined ||
        stops.some((stop) => stop.answerSdp === sdp)
      )
        return;
      call.answerSdp = sdp;
      yield* Deferred.succeed(call.answer, sdp);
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
    const done = yield* Deferred.make<void>();
    if (calls.get(threadId) !== call) return;
    if (call.stopping !== undefined) return yield* Deferred.await(call.stopping);
    call.stopping = done;
    yield* client.raw.request("thread/realtime/stop", { threadId }).pipe(
      Effect.timeout("5 seconds"),
      Effect.matchEffect({
        onFailure: () =>
          Effect.logWarning("codex.voice.transport", { threadId, status: "stop-unconfirmed" }),
        onSuccess: () =>
          Effect.logInfo("codex.voice.transport", { threadId, status: "stop-acknowledged" }),
      }),
      // Notifications carry only the thread id. Give the previous transport time to drain.
      Effect.andThen(Deferred.await(call.closed).pipe(Effect.timeout("3 seconds"), Effect.ignore)),
      Effect.ensuring(
        Effect.sync(() => delete call.stopping).pipe(
          Effect.andThen(Deferred.succeed(done, undefined)),
        ),
      ),
    );
  });

  const start = Effect.fn("CodexRealtimeVoice.start")(function* (
    threadId: string,
    offer: string,
    input?: VoiceInput,
  ): Effect.fn.Return<
    ProviderAdapter.ProviderAdapterRealtimeVoiceCall,
    ProviderAdapter.ProviderAdapterError,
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
      () =>
        stop(threadId, call).pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              const now = yield* Clock.currentTimeMillis;
              if (calls.get(threadId) === call) {
                // A missing closed notification may arrive after the next offer has started.
                for (const id of recentStops.keys()) currentStops(id, now);
                const stops = recentStops.get(threadId) ?? [];
                stops.push({
                  expiresAt: now + lateNotificationWindowMs,
                  answerSdp: call.answerSdp,
                  awaitingClose: true,
                });
                recentStops.set(threadId, stops);
                calls.delete(threadId);
              }
              yield* Deferred.succeed(call.terminal, "closed");
            }),
          ),
        ),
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

  const forSession = <InitError, ReadError>(
    session: VoiceSession<InitError, ReadError>,
  ): ProviderAdapter.ProviderAdapterRealtimeVoice => ({
    start: Effect.fn("CodexAdapter.realtimeVoice.start")(function* (input) {
      if (input.offer === undefined) return yield* new VoiceOperationError({ reason: "signaling" });
      const threadId = yield* session.getNativeThreadId(input.providerThread);
      yield* session.ensureInitialized.pipe(
        Effect.mapError(() => protocolError("Codex voice initialization failed.")),
      );
      const execution = yield* session
        .permissions(input.runtimePolicy)
        .pipe(Effect.mapError((cause) => VoiceOperationError.withCause("runtime-policy", cause)));
      const defaults = session.defaults(input.runtimePolicy.runtimeMode);
      yield* prepareVoicePolicy(threadId, session.readPolicy(threadId), {
        approvalPolicy: execution.approvalPolicy ?? defaults.approvalPolicy,
        approvalsReviewer: execution.approvalsReviewer,
        sandboxPolicy: execution.sandboxPolicy ?? defaults.sandboxPolicy,
      });
      session.clearApprovals(threadId);
      if (yield* session.findActiveTurn(threadId)) {
        return yield* new VoiceOperationError({ reason: "not-idle" });
      }
      return yield* start(threadId, input.offer, input);
    }),
  });

  const beforeTurn = Effect.fnUntraced(function* (threadId: string, policy: RuntimePolicy) {
    const call = calls.get(threadId);
    if (call?.input === undefined || !policyChanged(call.input.runtimePolicy, policy)) return;
    yield* stop(threadId, call);
    if (!(yield* Deferred.isDone(call.closed))) {
      return yield* protocolError(
        "Codex voice must close before changing the thread's execution policy.",
      );
    }
  });

  return {
    start,
    forSession,
    beforeTurn,
    logVoiceEvent,
    isActive: (threadId: string) => calls.has(threadId),
    inputFor: (threadId: string) => calls.get(threadId)?.input,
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
