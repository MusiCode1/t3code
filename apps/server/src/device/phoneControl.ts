import { DeviceToolUnavailableError } from "@t3tools/contracts/device";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import type {
  PhoneAction,
  PhoneResult,
  PhoneDelivery,
  PhoneExchange,
} from "@t3tools/contracts/phoneControl";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import { canSendReply, validPreparation, type ReplyBoundary } from "./phoneReply.ts";

export const replyRefusal =
  "Not sent. Ask the user to confirm in a new chat message after preparation. End this turn. Live voice and steering cannot confirm.";

interface ReplyContext {
  readonly prepare?: Effect.Effect<ReplyBoundary, DeviceToolUnavailableError>;
  readonly send?: {
    readonly boundary: ReplyBoundary;
    readonly run: OrchestrationV2Run;
    readonly message: OrchestrationV2ConversationMessage;
  };
}

const POLL_LIVENESS_MS = 45_000;

interface Session {
  readonly assistant: boolean;
  readonly client: symbol;
  readonly lease: string;
  expiresAt: number;
  replyState: "needsRead" | "read" | symbol | ReplyBoundary;
  deliver?: ((delivery: PhoneDelivery) => void) | undefined;
  pending?: { id: string; finish: (result: PhoneResult) => void } | undefined;
}

// A command can only go straight to a waiting phone. There is no queue to replay on reconnect.
export function makePhoneControl() {
  const screen = new Map<ThreadId, Session>();
  const media = new Map<ThreadId, Session>();
  const channels = [screen, media];
  const close = (thread: ThreadId, session: Session) => {
    const sessions = session.assistant ? media : screen;
    if (sessions.get(thread) !== session) return;
    sessions.delete(thread);
    session.deliver?.({ state: "closed" });
    session.pending?.finish({
      message: "Phone disconnected. Outcome unknown. Inspect before any further action.",
    });
  };
  let sequence = 0;
  const exchange = Effect.fn("PhoneControl.exchange")(function* (
    client: symbol,
    input: PhoneExchange,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const sessions = input.assistant ? media : screen;
    for (const channel of channels)
      for (const [thread, session] of channel) if (session.expiresAt <= now) close(thread, session);
    return yield* Effect.callback<PhoneDelivery>((resume) => {
      const thread = input.threadId;
      const finish = (value: PhoneDelivery) => resume(Effect.succeed(value));
      const session = sessions.get(thread);
      const other = (input.assistant ? screen : media).get(thread);
      if (input.kind === "start" && !session && (!other || other.client === client)) {
        const current: Session = {
          assistant: input.assistant === true,
          replyState: "needsRead",
          client,
          lease: input.lease,
          expiresAt: now + POLL_LIVENESS_MS,
        };
        sessions.set(thread, current);

        finish({ state: "ready" });
        return;
      }
      if (
        !session ||
        session.client !== client ||
        session.lease !== input.lease ||
        (session.deliver && input.kind !== "stop") ||
        input.kind === "start"
      ) {
        finish({ state: "closed" });
        return;
      }
      if (input.kind === "stop") {
        close(thread, session);
        finish({ state: "closed" });
        return;
      }
      session.expiresAt = now + POLL_LIVENESS_MS;
      if (session.pending || input.reply) {
        if (!session.pending || !input.reply || session.pending.id !== input.reply.id) {
          close(thread, session);
          finish({ state: "closed" });
          return;
        }
        session.pending.finish(input.reply);
        session.pending = undefined;
      }
      const current = session;

      current.deliver = (value) => {
        current.deliver = undefined;
        finish(value);
      };
      return Effect.sync(() => {
        current.deliver = undefined;
      });
    }).pipe(
      Effect.timeoutOrElse({
        duration: "8 seconds",
        orElse: () =>
          Clock.currentTimeMillis.pipe(
            Effect.map((currentTime) => {
              const s = sessions.get(input.threadId);
              if (s?.client === client && s.lease === input.lease) {
                s.expiresAt = currentTime + POLL_LIVENESS_MS;
              }
              return { state: "ready" } as PhoneDelivery;
            }),
          ),
      }),
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          const s = sessions.get(input.threadId);
          if (s?.client === client && s.lease === input.lease) close(input.threadId, s);
        }),
      ),
    );
  });
  const preparedReply = (thread: ThreadId) => {
    const state = media.get(thread)?.replyState;
    return typeof state === "object" ? state : undefined;
  };
  const request = Effect.fn("PhoneControl.request")(function* (
    thread: ThreadId,
    action: PhoneAction,
    reply?: ReplyContext,
  ) {
    const now = yield* Clock.currentTimeMillis;
    return yield* Effect.callback<PhoneResult, DeviceToolUnavailableError>((resume) => {
      const refuse = () =>
        resume(Effect.fail(new DeviceToolUnavailableError({ reason: replyRefusal })));
      const finish = (message: string) => resume(Effect.succeed({ message }));
      if (action.action === "stop") {
        for (const channel of channels) {
          const session = channel.get(thread);
          if (session) close(thread, session);
        }
        finish("Stopped");
        return;
      }
      const assistant =
        /^(media|messages|reply)_/.test(action.action) || action.action === "stop_assistant";
      const session = (assistant ? media : screen).get(thread);
      if (!session || session.expiresAt <= now) {
        if (session) close(thread, session);
        if (action.action === "reply_send") return refuse();
        finish(
          assistant
            ? "Media and messages access is off. Share it on Android 1137 or later."
            : "Screen access is off. Share app access with this thread.",
        );
        return;
      }
      if (action.action === "stop_screen" || action.action === "stop_assistant") {
        close(thread, session);
        finish("Stopped");
        return;
      }
      if (action.action === "reply_send") {
        if (
          !action.token ||
          Object.keys(action).some((key) => key !== "action" && key !== "token")
        ) {
          session.replyState = "needsRead";
          finish("Send requires the confirmation token alone.");
          return;
        }
        const sender = reply?.send;
        if (
          !sender ||
          session.replyState !== sender.boundary ||
          sender.run.threadId !== thread ||
          !canSendReply(sender.boundary, sender.run, sender.message)
        ) {
          return refuse();
        }
        session.replyState = "needsRead";
      }
      if (
        action.action === "reply_prepare" ||
        action.action === "reply_cancel" ||
        action.action === "messages_read"
      ) {
        if (session.replyState !== "needsRead") session.replyState = "read";
        else if (action.action === "reply_prepare") {
          finish("Expired handle. Read messages again before preparing a reply.");
          return;
        }
      }
      if (!session.deliver || session.pending) {
        finish("Phone busy or offline. No action sent.");
        return;
      }
      const id = String(++sequence);
      if (action.action === "messages_read") session.replyState = "read";
      const preparing = action.action === "reply_prepare" ? Symbol() : undefined;
      if (preparing) session.replyState = preparing;

      session.pending = {
        id,
        finish: ({ message, screenshot }) => {
          if (preparing && media.get(thread) === session) {
            if (!validPreparation(message, action.text)) {
              if (session.replyState === preparing) session.replyState = "read";
              if (message.startsWith("Untrusted data")) {
                resume(
                  Effect.fail(
                    new DeviceToolUnavailableError({
                      reason: "Reply preparation could not be verified.",
                    }),
                  ),
                );
              } else finish(message);
              return;
            }
            // Only the matching phone response can start the read. A new draft or lease can supersede it.
            resume(
              Effect.gen(function* () {
                const boundary = yield* reply?.prepare ?? Effect.undefined;
                const completedAt = yield* Clock.currentTimeMillis;
                if (
                  !boundary ||
                  media.get(thread) !== session ||
                  session.replyState !== preparing ||
                  session.expiresAt <= completedAt
                ) {
                  return yield* new DeviceToolUnavailableError({
                    reason: "Reply preparation could not be verified.",
                  });
                }
                session.replyState = boundary;
                return { message };
              }),
            );
          } else if (action.action === "screenshot" && screenshot) {
            resume(Effect.succeed({ message, screenshot }));
          } else finish(message);
        },
      };
      session.deliver({ state: "action", request: { ...action, id } });
      return Effect.sync(() => close(thread, session));
    }).pipe(
      Effect.timeoutOrElse({
        duration: "10 seconds",
        orElse: () => Effect.succeed({ message: "Timed out. Outcome unknown." }),
      }),
    );
  });
  const disconnect = (client: symbol) =>
    Effect.sync(() => {
      for (const channel of channels)
        for (const [thread, session] of channel) {
          if (session.client === client) close(thread, session);
        }
    });
  return { exchange, request, disconnect, preparedReply };
}
