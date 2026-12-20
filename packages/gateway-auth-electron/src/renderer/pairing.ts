import * as Effect from "effect/Effect";

interface GatewayPairingBridge {
  open(id: string): Promise<{ origin: string; pairingCredential: string } | null>;
  finish(id: string, paired: boolean): Promise<boolean | null>;
}

export const pairThroughGateway = Effect.fn("gatewayAuth.pairThroughGateway")(function* <
  A,
  E,
  R,
  GatewayError,
>(
  access: GatewayPairingBridge,
  id: string,
  pair: (host: string, code: string) => Effect.Effect<A, E, R>,
  gatewayError: (failure: {
    readonly reason: "authentication";
    readonly detail: string;
  }) => GatewayError,
) {
  const handoffFailed = () =>
    gatewayError({ reason: "authentication", detail: "Cloudflare Access operation failed" });
  return yield* Effect.gen(function* () {
    const handoff = yield* Effect.tryPromise({
      try: () => access.open(id),
      catch: handoffFailed,
    });
    if (handoff === null) return yield* Effect.interrupt;
    const registered = yield* pair(handoff.origin, handoff.pairingCredential);
    const committed = yield* Effect.tryPromise({
      try: () => access.finish(id, true),
      catch: handoffFailed,
    });
    return committed ? registered : yield* Effect.interrupt;
  }).pipe(
    Effect.ensuring(
      Effect.ignore(
        Effect.tryPromise({
          try: () => access.finish(id, false),
          catch: handoffFailed,
        }),
      ),
    ),
  );
});
