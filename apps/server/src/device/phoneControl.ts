import * as Clock from "effect/Clock";
import type {
  PhoneAction,
  PhoneResult,
  PhoneDelivery,
  PhoneExchange,
} from "@t3tools/contracts/phoneControl";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

const POLL_LIVENESS_MS = 45_000;

interface Session {
  readonly assistant: boolean;
  readonly client: symbol;
  readonly lease: string;
  expiresAt: number;
  replyState: "needsRead" | "read" | "prepared";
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
  const request = Effect.fn("PhoneControl.request")(function* (
    thread: ThreadId,
    action: PhoneAction,
  ) {
    const now = yield* Clock.currentTimeMillis;
    return yield* Effect.callback<PhoneResult>((resume) => {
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
      // A rejected send may never reach Android. Invalidate the whole read here too.
      const prepared = session.replyState === "prepared";
      if (action.action === "reply_send") session.replyState = "needsRead";
      else if (prepared && action.action.startsWith("reply_")) session.replyState = "read";
      if (action.action === "reply_prepare" && session.replyState === "needsRead") {
        finish("Expired handle. Read messages again before preparing a reply.");
        return;
      }
      if (
        action.action === "reply_send" &&
        (!action.token || Object.keys(action).some((key) => key !== "action" && key !== "token"))
      ) {
        finish("Send requires the confirmation token alone.");
        return;
      }
      if (action.action === "reply_send" && !prepared) {
        finish("Expired token. Prepare the reply again and obtain fresh confirmation.");
        return;
      }
      if (!session.deliver || session.pending) {
        finish("Phone busy or offline. No action sent.");
        return;
      }
      const id = String(++sequence);
      if (action.action === "messages_read") session.replyState = "read";
      if (action.action === "reply_prepare") session.replyState = "prepared";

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
      for (const channel of channels)
        for (const [thread, session] of channel) {
          if (session.client === client) close(thread, session);
        }
    });
  return { exchange, request, disconnect };
}
