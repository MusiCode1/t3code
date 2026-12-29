import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { CodexAppServerClient } from "effect-codex-app-server/client";
import type * as CodexRpc from "effect-codex-app-server/rpc";
import type * as CodexSchema from "effect-codex-app-server/schema";
import type * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

import { parseCodexVoiceHandoff } from "./CodexVoiceHandoff.ts";

type UserMessageText = (content: ReadonlyArray<CodexSchema.V2UserInput>) => string;

interface VoiceHandoffItem {
  readonly id: string;
  readonly text: string;
}

// A tail flush rules out adoption. An unrelated item leaves ownership undecided.
export function handoffEvidence(
  item: CodexSchema.V2ThreadItem,
  userMessageText: UserMessageText,
): VoiceHandoffItem | null | undefined {
  if (item.type !== "userMessage") return;
  const parsed = parseCodexVoiceHandoff(userMessageText(item.content));
  if (parsed?.kind === "tail-flush") return null;
  if (parsed?.kind === "handoff") return { id: item.id, text: parsed.text };
}

type TurnNotification = {
  readonly threadId: string;
  readonly turnId?: string | null;
  readonly turn?: { readonly id: string };
};

type ItemNotification = CodexRpc.ServerNotificationParamsByMethod[
  | "item/started"
  | "item/completed"];
type NotificationHandler = CodexAppServerClient["Service"]["handleServerNotification"];

export function routeTurnNotifications(
  handle: NotificationHandler,
  gate: ReturnType<typeof makeCodexVoiceTurnGate>,
  userMessageText: UserMessageText,
): NotificationHandler {
  return (method, handler) =>
    handle(method, (payload) => {
      const notification = payload as TurnNotification;
      const nativeTurnId = notification.turnId ?? notification.turn?.id;
      if (nativeTurnId === undefined) return handler(payload);
      const evidence =
        method === "item/started" || method === "item/completed"
          ? handoffEvidence((payload as ItemNotification).item, userMessageText)
          : undefined;
      return gate.route({
        nativeThreadId: notification.threadId,
        nativeTurnId,
        deliver: handler(payload).pipe(Effect.ignore),
        ...(evidence === undefined ? {} : { evidence }),
        ...(method === "turn/completed" ? { terminal: true } : {}),
      });
    });
}

interface Candidate {
  readonly nativeThreadId: string;
  readonly queued: Array<Effect.Effect<void>>;
  readonly evidence: Deferred.Deferred<VoiceHandoffItem | null>;
  readonly registered: Deferred.Deferred<boolean>;
  readonly textOwner: Deferred.Deferred<Effect.Effect<void>>;
  overflowed: boolean;
  terminal?: Effect.Effect<void>;
}

const maxPendingTurns = 32;
const maxPendingNotifications = 256;
const deadline = "4 seconds";

export function makeCodexVoiceTurnGate(scope: Scope.Scope) {
  const turns = new Map<string, Candidate>();

  const handoff = (nativeTurnId: string) => turns.get(nativeTurnId);

  const begin = Effect.fn("CodexVoiceTurnGate.begin")(function* (input: {
    readonly nativeThreadId: string;
    readonly nativeTurnId: string;
    readonly adopt: (item: VoiceHandoffItem, isCurrent: () => boolean) => Effect.Effect<boolean>;
    readonly reject: Effect.Effect<void>;
    /** Settles when a concurrent turn/start can no longer claim this candidate. */
    readonly textStartDone?: Deferred.Deferred<void>;
  }) {
    if (turns.has(input.nativeTurnId)) return true;
    if (turns.size >= maxPendingTurns) return false;
    const candidate: Candidate = {
      nativeThreadId: input.nativeThreadId,
      queued: [],
      evidence: yield* Deferred.make<VoiceHandoffItem | null>(),
      registered: yield* Deferred.make<boolean>(),
      textOwner: yield* Deferred.make<Effect.Effect<void>>(),
      overflowed: false,
    };
    turns.set(input.nativeTurnId, candidate);
    const isCurrent = () => handoff(input.nativeTurnId) === candidate && !candidate.overflowed;
    yield* Effect.gen(function* () {
      const owner = yield* Effect.race(
        Deferred.await(candidate.evidence).pipe(
          Effect.map((item) => ({ kind: "voice", item }) as const),
        ),
        Deferred.await(candidate.textOwner).pipe(
          Effect.map((register) => ({ kind: "text", register }) as const),
        ),
      ).pipe(
        Effect.timeout(deadline),
        Effect.orElseSucceed(() => null),
      );
      let adopted = false;
      if (owner?.kind === "text") {
        yield* owner.register;
        adopted = true;
      } else if (owner?.item) {
        adopted = isCurrent() && (yield* input.adopt(owner.item, isCurrent));
      }
      if (
        !adopted &&
        (input.textStartDone !== undefined || (owner?.kind === "voice" && owner.item !== null))
      ) {
        const text = yield* Effect.race(
          Deferred.await(candidate.textOwner),
          input.textStartDone === undefined
            ? Effect.sleep(deadline).pipe(Effect.as(null))
            : Deferred.await(input.textStartDone).pipe(Effect.as(null)),
        );
        if (text !== null) {
          yield* text;
          adopted = true;
        }
      }
      yield* Deferred.succeed(candidate.registered, adopted);
      if (!adopted) {
        turns.delete(input.nativeTurnId);
        yield* input.reject;
        return;
      }
      while (true) {
        const queued = candidate.queued.shift();
        if (queued !== undefined) {
          yield* queued;
          continue;
        }
        if (candidate.terminal !== undefined) {
          const terminal = candidate.terminal;
          delete candidate.terminal;
          yield* terminal;
          continue;
        }
        turns.delete(input.nativeTurnId);
        return;
      }
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => turns.delete(input.nativeTurnId)).pipe(
          Effect.andThen(Deferred.succeed(candidate.registered, false)),
        ),
      ),
      Effect.forkIn(scope, { startImmediately: true }),
    );
    return true;
  });

  const waitForCandidate = (candidate: Candidate | undefined) =>
    candidate === undefined
      ? Effect.void
      : Deferred.await(candidate.registered).pipe(Effect.timeout(deadline), Effect.ignore);

  return {
    begin,
    beginHandoff: (input: {
      readonly nativeThreadId: string;
      readonly nativeTurnId: string;
      readonly startedAt: DateTime.Utc;
      readonly textStartDone: Deferred.Deferred<void> | undefined;
      readonly adoptHandoff:
        | Parameters<ProviderAdapter.ProviderAdapterRealtimeVoice["start"]>[0]["adoptHandoff"]
        | undefined;
      readonly register: (turn: {
        readonly turnInput: ProviderAdapter.ProviderAdapterTurnInput;
        readonly nativeTurnId: string;
        readonly firstVoiceItemId: string;
        readonly startedAt: DateTime.Utc;
      }) => Effect.Effect<void, ProviderAdapter.ProviderAdapterError>;
      readonly isRegistered: Effect.Effect<boolean>;
      readonly reject: Effect.Effect<void>;
    }) =>
      begin({
        nativeThreadId: input.nativeThreadId,
        nativeTurnId: input.nativeTurnId,
        ...(input.textStartDone === undefined ? {} : { textStartDone: input.textStartDone }),
        reject: input.reject,
        adopt: (item, isCurrent) =>
          input.adoptHandoff === undefined
            ? Effect.succeed(false)
            : input
                .adoptHandoff({
                  nativeTurnId: input.nativeTurnId,
                  nativeItemId: item.id,
                  text: item.text,
                  startedAt: input.startedAt,
                  isCurrent,
                  register: (turnInput) =>
                    input.register({
                      turnInput,
                      nativeTurnId: input.nativeTurnId,
                      firstVoiceItemId: item.id,
                      startedAt: input.startedAt,
                    }),
                })
                .pipe(Effect.andThen(input.isRegistered)),
      }),
    claimText: (nativeTurnId: string, register: Effect.Effect<void>) =>
      Effect.suspend(() => {
        const candidate = handoff(nativeTurnId);
        return candidate === undefined
          ? Effect.succeed(false)
          : Deferred.succeed(candidate.textOwner, register).pipe(
              Effect.andThen(Deferred.await(candidate.registered)),
            );
      }),
    awaitRegistration: (nativeTurnId: string) =>
      Effect.suspend(() => waitForCandidate(handoff(nativeTurnId))),
    awaitThreadRegistration: (nativeThreadId: string) =>
      Effect.suspend(() => {
        const candidates = Array.from(turns.values()).filter(
          (candidate) => candidate.nativeThreadId === nativeThreadId,
        );
        return candidates.length === 1 ? waitForCandidate(candidates[0]) : Effect.void;
      }),
    route: (input: {
      readonly nativeThreadId: string;
      readonly nativeTurnId: string;
      readonly deliver: Effect.Effect<void>;
      readonly evidence?: VoiceHandoffItem | null;
      readonly terminal?: true;
    }) =>
      Effect.suspend(() => {
        const candidate = handoff(input.nativeTurnId);
        if (candidate?.nativeThreadId !== input.nativeThreadId) return input.deliver;
        if (candidate.overflowed || candidate.queued.length >= maxPendingNotifications) {
          // A time-of-check race can leave an adopted run. Reserve its terminal notification.
          if (input.terminal) candidate.terminal ??= input.deliver;
          if (candidate.overflowed) return Effect.void;
          candidate.overflowed = true;
          return Deferred.succeed(candidate.evidence, null).pipe(
            Effect.andThen(
              Effect.logWarning("codex.voice.handoff-buffer-limit", {
                nativeThreadId: input.nativeThreadId,
                nativeTurnId: input.nativeTurnId,
              }),
            ),
          );
        }
        candidate.queued.push(input.deliver);
        return input.evidence === undefined
          ? Effect.void
          : Deferred.succeed(candidate.evidence, input.evidence).pipe(Effect.asVoid);
      }),
  };
}
