import type { AuthSessionState } from "@t3tools/contracts/auth";
// fork(gateway-auth): verify configured identities before issuing a browser session.
import * as ExternalIdentity from "@t3tools/gateway-auth-core/server/identity";
import type * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import type { EnvironmentAuth } from "./EnvironmentAuth.ts";
import { deriveAuthClientMetadata } from "./utils.ts";

export const makeSignIn = Effect.fn("GatewaySession.makeSignIn")(function* <E>(
  serverAuth: EnvironmentAuth["Service"],
  defaultCookieName: string,
  appendSessionCookie: (
    request: HttpServerRequest.HttpServerRequest,
    name: string,
    token: string,
    expiresAt: DateTime.DateTime,
  ) => Effect.Effect<void, E, HttpServerRequest.HttpServerRequest>,
  appendCredentialResponseHeaders: Effect.Effect<void, never, HttpServerRequest.HttpServerRequest>,
) {
  const providers = Option.getOrElse(
    yield* Effect.serviceOption(ExternalIdentity.ExternalIdentity),
    () => [],
  );

  if (providers.length === 0) return undefined;
  return Effect.fn("environment.auth.externalIdentity")(function* (
    request: HttpServerRequest.HttpServerRequest,
    unauthenticated: AuthSessionState,
  ) {
    const match = yield* ExternalIdentity.verifyRequest(providers, request);
    if (Option.isNone(match)) return unauthenticated;
    const { provider, identity } = match.value;
    const label = `${identity.email} (${provider.label})`;
    const signedIn = yield* serverAuth
      .createPairingLink({ ttl: Duration.minutes(1), label, subject: provider.id })
      .pipe(
        Effect.flatMap((link) =>
          serverAuth.createBrowserSession(link.credential, deriveAuthClientMetadata({ request })),
        ),
        Effect.option,
      );
    if (Option.isNone(signedIn)) {
      yield* Effect.logWarning("Could not open a session for external sign-in", {
        provider: provider.id,
      });
      return unauthenticated;
    }
    const { response, sessionToken, cookieName } = signedIn.value;
    yield* appendSessionCookie(
      request,
      cookieName ?? defaultCookieName,
      sessionToken,
      response.expiresAt,
    );
    yield* appendCredentialResponseHeaders;
    yield* Effect.logInfo("Signed in a browser through external identity", {
      provider: provider.id,
      email: identity.email,
    });
    return { ...unauthenticated, ...response } satisfies AuthSessionState;
  });
});
