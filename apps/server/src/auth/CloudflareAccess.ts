/**
 * Opens a browser session for requests that Cloudflare Access let through, named after the email
 * in its signed `Cf-Access-Jwt-Assertion`. Access policies decide who gets in; the assertion is
 * verified against the team's signing keys, so a client that bypasses Access cannot forge it.
 */
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Signature from "effect/crypto/Signature";
import * as Effect from "effect/Effect";
import * as JoseError from "effect/jose/JoseError";
import * as Jwks from "effect/jose/Jwks";
import * as Jwt from "effect/jose/Jwt";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpClient, HttpServerRequest } from "effect/http";

export const CLOUDFLARE_ACCESS_ASSERTION_HEADER = "cf-access-jwt-assertion";
const CLOUDFLARE_ACCESS_TEAM_DOMAIN_ENV = "T3CODE_CLOUDFLARE_ACCESS_TEAM_DOMAIN";
const CLOUDFLARE_ACCESS_AUDIENCE_ENV = "T3CODE_CLOUDFLARE_ACCESS_AUD";

// Cloudflare rotates Access signing keys; an unknown kid refetches once.
const KEY_SET_CACHE_TTL_MS = 10 * 60 * 1000;

export interface CloudflareAccessSettings {
  /** The team domain, such as `example.cloudflareaccess.com`. */
  readonly teamDomain: string;
  /** Audience tags of the Access applications in front of this server. */
  readonly audiences: ReadonlyArray<string>;
}

export interface CloudflareAccessIdentity {
  readonly email: string;
}

export class CloudflareAccess extends Context.Service<
  CloudflareAccess,
  {
    readonly enabled: boolean;
    /** The allowed identity a request's Access assertion proves, or none. Never fails. */
    readonly verifyRequest: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<Option.Option<CloudflareAccessIdentity>>;
  }
>()("t3/auth/CloudflareAccess") {}

const listSetting = (value: string): ReadonlyArray<string> =>
  value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

/** Settings from raw values; undefined unless both the team and the audience are set. */
export function parseCloudflareAccessSettings(input: {
  readonly teamDomain: string | undefined;
  readonly audiences: string | undefined;
}): CloudflareAccessSettings | undefined {
  const teamDomain = (input.teamDomain ?? "")
    .trim()
    .replace(/^https:\/\//i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
  const audiences = listSetting(input.audiences ?? "");
  if (teamDomain.length === 0 || !/^[a-z0-9.-]+$/.test(teamDomain)) return undefined;
  if (audiences.length === 0) return undefined;
  return { teamDomain, audiences };
}

export class CloudflareAccessKeysError extends Schema.TaggedError<CloudflareAccessKeysError>()(
  "CloudflareAccessKeysError",
  { status: Schema.Number },
) {
  override get message(): string {
    return `Cloudflare Access signing keys returned HTTP ${this.status}.`;
  }
}

const AccessClaims = Schema.Struct({
  email: Schema.optionalKey(Schema.String),
});
const decodeKeySet = Schema.decodeUnknownEffect(Jwks.KeySet);

const verifyNothing = Effect.fn("CloudflareAccess.verifyNothing")(function* (
  _request: HttpServerRequest.HttpServerRequest,
) {
  return yield* Effect.succeedNone;
});

export const make = Effect.fn("CloudflareAccess.make")(function* (
  settings: CloudflareAccessSettings | undefined,
) {
  if (settings === undefined) {
    return CloudflareAccess.of({ enabled: false, verifyRequest: verifyNothing });
  }
  const http = yield* HttpClient.HttpClient;
  const signature = yield* Signature.Signature;
  const issuer = `https://${settings.teamDomain}`;
  const certsUrl = `${issuer}/cdn-cgi/access/certs`;

  let keySet: { readonly keys: Jwks.KeySet; readonly expiresAt: number } | undefined;
  const fetchKeySet = http.get(certsUrl).pipe(
    Effect.filterOrFail(
      (response) => response.status === 200,
      (response) => new CloudflareAccessKeysError({ status: response.status }),
    ),
    Effect.flatMap((response) => response.json),
    Effect.flatMap(decodeKeySet),
    Effect.timeout("5 seconds"),
    Effect.tap((keys) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        keySet = { keys, expiresAt: now + KEY_SET_CACHE_TTL_MS };
      }),
    ),
  );

  const verifyWith = (keys: Jwks.KeySet, token: string) =>
    Jwks.makeLocal(keys).pipe(
      Effect.flatMap((jwks) =>
        Jwt.verifyWithKeySet(AccessClaims, token, {
          issuer,
          audience: settings.audiences,
          algorithms: ["RS256"],
          clockTolerance: "5 seconds",
          requiredClaims: ["exp"],
        }).pipe(Effect.provideService(Jwks.Jwks, jwks)),
      ),
      Effect.provideService(Signature.Signature, signature),
    );

  const verifyToken = Effect.fn("CloudflareAccess.verifyToken")(function* (token: string) {
    const fresh = fetchKeySet.pipe(Effect.flatMap((keys) => verifyWith(keys, token)));
    const cached = keySet;
    return yield* cached === undefined || cached.expiresAt <= (yield* Clock.currentTimeMillis)
      ? fresh
      : verifyWith(cached.keys, token).pipe(
          Effect.catchIf(
            (error) => JoseError.isJoseError(error) && error.reason._tag === "KeyNotFound",
            () => fresh,
          ),
        );
  });

  const verifyRequest = (request: HttpServerRequest.HttpServerRequest) => {
    const token = request.headers[CLOUDFLARE_ACCESS_ASSERTION_HEADER]?.trim();
    if (token === undefined || token.length === 0) return Effect.succeedNone;
    return verifyToken(token).pipe(
      Effect.map((verified) => {
        // Service tokens carry no email, so they never open a browser session.
        const email = verified.claims.email?.trim().toLowerCase();
        return email === undefined || email.length === 0
          ? Option.none<CloudflareAccessIdentity>()
          : Option.some({ email });
      }),
      Effect.catchCause((cause) =>
        Effect.logWarning("Rejected a Cloudflare Access assertion", cause).pipe(
          Effect.as(Option.none<CloudflareAccessIdentity>()),
        ),
      ),
    );
  };

  yield* Effect.logInfo("Cloudflare Access sign-in is enabled", {
    teamDomain: settings.teamDomain,
    audiences: settings.audiences.length,
  });
  return CloudflareAccess.of({ enabled: true, verifyRequest });
});

const readSetting = (name: string) =>
  Config.String(name).pipe(Config.option, Config.map(Option.getOrUndefined));

export const layer = Layer.effect(
  CloudflareAccess,
  Effect.gen(function* () {
    const raw = {
      teamDomain: yield* readSetting(CLOUDFLARE_ACCESS_TEAM_DOMAIN_ENV),
      audiences: yield* readSetting(CLOUDFLARE_ACCESS_AUDIENCE_ENV),
    };
    const settings = parseCloudflareAccessSettings(raw);
    if (settings === undefined && Object.values(raw).some((value) => value !== undefined)) {
      yield* Effect.logWarning(
        `Cloudflare Access sign-in stays off: set both ${CLOUDFLARE_ACCESS_TEAM_DOMAIN_ENV} and ${CLOUDFLARE_ACCESS_AUDIENCE_ENV}.`,
      );
    }
    return yield* make(settings);
  }),
);
