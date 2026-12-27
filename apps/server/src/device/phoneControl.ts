import * as Clock from "effect/Clock";
import type {
  PhoneAction,
  PhoneResult,
  PhoneDelivery,
  PhoneExchange,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

const POLL_LIVENESS_MS = 45_000;

interface Session {
  readonly assistant: boolean;
  readonly client: symbol;
  readonly lease: string;
  expiresAt: number;
  deliver?: ((delivery: PhoneDelivery) => void) | undefined;
  pending?: { id: string; finish: (result: PhoneResult) => void } | undefined;
}

// A command can only go straight to a waiting phone. There is no queue to replay on reconnect.
export function makePhoneControl() {
  const sessions = new Map<ThreadId, Session>();
  const close = (thread: ThreadId, session: Session) => {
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
    for (const [thread, session] of sessions) if (session.expiresAt <= now) close(thread, session);
    return yield* Effect.callback<PhoneDelivery>((resume) => {
      const thread = input.threadId;
      const finish = (value: PhoneDelivery) => resume(Effect.succeed(value));
      const session = sessions.get(thread);
      if (input.kind === "start" && !session) {
        const current: Session = {
          assistant: input.assistant === true,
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
  const request = Effect.fn("PhoneControl.request")(function* (
    thread: ThreadId,
    action: PhoneAction,
  ) {
    const now = yield* Clock.currentTimeMillis;
    return yield* Effect.callback<PhoneResult>((resume) => {
      const session = sessions.get(thread);
      const finish = (message: string) => resume(Effect.succeed({ message }));
      const assistant = /^(media|messages|reply)_/.test(action.action);
      if (!session || session.expiresAt <= now) {
        if (session) close(thread, session);
        finish(
          assistant
            ? "Share Media and messages with this thread on Android 1137 or later."
            : "No phone shared with this thread.",
        );
        return;
      }
      if (action.action === "stop") {
        close(thread, session);
        finish("Stopped");
        return;
      }
      if (assistant !== session.assistant) {
        finish(
          assistant
            ? "Update Android to 1137 or later and share Media and messages with this thread."
            : "Screen access is off. Share the screen separately.",
        );
        return;
      }
      if (
        action.action === "reply_send" &&
        (!action.token || Object.keys(action).some((key) => key !== "action" && key !== "token"))
      ) {
        finish("Send requires the confirmation token alone.");
        return;
      }
      if (!session.deliver || session.pending) {
        finish("Phone busy or offline. No action sent.");
        return;
      }
      const id = String(++sequence);

      session.pending = {
        id,
        finish: ({ message, screenshot }) => {
          if (action.action === "screenshot" && screenshot) {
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
      for (const [thread, session] of sessions) {
        if (session.client === client) close(thread, session);
      }
    });
  return { exchange, request, disconnect };
}
