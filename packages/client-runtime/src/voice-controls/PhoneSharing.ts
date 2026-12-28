import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  PhoneAction,
  PhoneDelivery,
  PhoneExchange,
  PhoneResult,
} from "@t3tools/contracts/phoneControl";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { phoneRecovery } from "./phoneShare.ts";

export class PhoneActionFailed extends Schema.TaggedError<PhoneActionFailed>()(
  "PhoneActionFailed",
  {
    cause: Schema.Defect(),
  },
) {}

export interface Lease {
  readonly target: ScopedThreadRef;
  readonly assistant: boolean;
  readonly valid: () => boolean;
  readonly epoch: () => number;
  readonly access: () => {
    readonly connected: boolean;
    readonly authorized: boolean;
    readonly connection: object | null;
  };
  readonly owner: () => ScopedThreadRef | null;
  readonly shared: () => Promise<boolean>;
  readonly invalidate: () => Promise<boolean>;
  readonly exchange: (
    kind: "start" | "next",
    reply?: PhoneExchange["reply"],
  ) => Promise<PhoneDelivery | null>;
  readonly action: (request: PhoneAction) => Effect.Effect<PhoneResult>;
  readonly reconnecting: () => boolean;
  readonly reconnect: () => void;
  readonly readActivation: () => Promise<(() => void) | null>;
  readonly watchMusic: () => () => void;
}

export class PhoneSharing extends Context.Service<
  PhoneSharing,
  {
    readonly poll: (lease: Lease) => Effect.Effect<void>;
  }
>()("@t3tools/client-runtime/voice-controls/PhoneSharing") {}

const poll = Effect.fn("PhoneSharing.poll")(function* (lease: Lease) {
  if (!lease.valid()) return;
  yield* Effect.acquireRelease(Effect.sync(lease.watchMusic), (unsubscribe) =>
    Effect.sync(unsubscribe),
  );
  let accepted = false;
  while (lease.valid()) {
    const epoch = lease.epoch();
    const connection = lease.access().connection;
    const online = () => {
      const access = lease.access();
      return (
        lease.valid() &&
        connection !== null &&
        lease.epoch() === epoch &&
        access.connected &&
        access.authorized &&
        access.connection === connection
      );
    };
    if (online()) {
      if (lease.assistant && accepted) {
        if (!(yield* Effect.promise(lease.invalidate)) || !lease.valid()) return;
      }
      let result = yield* Effect.promise(() => lease.exchange("start"));
      while (lease.valid() && result) {
        if (result.state === "closed") return;
        if (!(yield* Effect.promise(lease.shared))) return;
        if (!online()) break;
        if (lease.reconnecting()) {
          const activate = yield* Effect.promise(lease.readActivation);
          if (!activate) return;
          if (!online()) break;
          accepted = true;
          activate();
        }
        const request = result.request;
        if (request) {
          const response = yield* lease.action(request);
          if (!(yield* Effect.promise(lease.shared))) return;
          if (!online()) break;
          result = yield* Effect.promise(() =>
            lease.exchange("next", { id: request.id, ...response }),
          );
        } else {
          result = yield* Effect.promise(() => lease.exchange("next"));
        }
      }
    }
    if (!lease.valid() || !accepted) return;
    if (lease.assistant) yield* Effect.promise(lease.invalidate);
    if (!lease.valid()) return;
    lease.reconnect();
    // Re-register the same lease without replaying an action from a lost connection.
    for (;;) {
      yield* Effect.sleep("1500 millis");
      if (!lease.valid()) return;
      const leaseValid = yield* Effect.promise(lease.shared);
      const access = lease.access();
      const recovery = phoneRecovery({
        owner: lease.owner(),
        target: lease.target,
        previouslyActive: accepted,
        leaseValid,
        connected: access.connected && access.connection !== null,
        authorized: access.authorized,
        stopped: !lease.valid(),
      });
      if (recovery === "stop") return;
      if (recovery === "restore") break;
    }
  }
}, Effect.scoped);

export const layer = Layer.succeed(PhoneSharing, PhoneSharing.of({ poll }));
