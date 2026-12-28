import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

type Request = HttpServerRequest.HttpServerRequest;

export interface VerifiedIdentity {
  readonly subject: string;
  readonly email: string;
}

export interface Provider {
  readonly id: string;
  readonly label: string;
  readonly verifyRequest: (request: Request) => Effect.Effect<Option.Option<VerifiedIdentity>>;
  /** Reads the credential to return to the app after this provider has verified the request. */
  readonly handoffToken?: (request: Request) => string | undefined;
}

export class ExternalIdentity extends Context.Service<ExternalIdentity, ReadonlyArray<Provider>>()(
  "@t3tools/gateway-auth-core/server/ExternalIdentity",
) {}

export function layer<E, R>(
  providers: ReadonlyArray<Effect.Effect<Option.Option<Provider>, E, R>>,
) {
  return Layer.effect(ExternalIdentity, Effect.all(providers).pipe(Effect.map(Arr.getSomes)));
}

export const verifyRequest = Effect.fn("ExternalIdentity.verifyRequest")(function* (
  providers: ReadonlyArray<Provider>,
  request: Request,
) {
  for (const provider of providers) {
    const identity = yield* provider.verifyRequest(request);
    if (Option.isSome(identity)) return Option.some({ provider, identity: identity.value });
  }
  return Option.none();
});
