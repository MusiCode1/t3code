import { PeerLinkError } from "@t3tools/contracts/peerLink";
import type {
  PeerLink,
  PeerLinkCreateInput,
  PeerLinkGateway,
  PeerLinkSummary,
} from "@t3tools/contracts/peerLink";
// fork(gateway-auth): compose the outbound provider for server-to-server peer links.
import { serviceAuthFromConfig } from "@t3tools/gateway-auth-cloudflare/server/service-auth";
import { secureOrigin } from "@t3tools/gateway-auth-core/core";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";

export const GatewayFetch = Context.Reference<typeof globalThis.fetch | undefined>(
  "t3/peer/PeerLinkGateway/GatewayFetch",
  { defaultValue: () => undefined },
);

export const peerLinkGatewayOrigin = (url: string): string | null => {
  const parsed = URL.parse(url);
  return parsed?.protocol === "https:" && !parsed.search && !parsed.hash ? secureOrigin(url) : null;
};

/** The authorized client of the link an operation is about; peer requests go through it when set. */
export const Client = Context.Reference<HttpClient.HttpClient | undefined>(
  "t3/peer/PeerLinkGateway/Client",
  { defaultValue: () => undefined },
);

const makeGatewayTransport = Effect.fn("PeerLinkGateway.makeTransport")(function* (
  httpClient: HttpClient.HttpClient,
  fetch: typeof globalThis.fetch,
) {
  const loadCredential = yield* serviceAuthFromConfig;
  return Effect.fn("PeerLinkGateway.transport")(function* (
    gateway: PeerLinkGateway | undefined,
    urls: ReadonlyArray<string>,
  ) {
    if (gateway !== "cloudflare-access") return undefined;
    const [url] = urls;
    const origin = url === undefined ? null : peerLinkGatewayOrigin(url);
    if (origin === null || urls.length !== 1) {
      return yield* new PeerLinkError({
        reason: "invalid_gateway_target",
        message:
          "Cloudflare Access peer links require a single HTTPS address without credentials, query, or fragment.",
      });
    }
    const authorized = yield* loadCredential(origin, fetch);
    if (authorized === undefined) {
      return yield* new PeerLinkError({
        reason: "gateway_auth_unavailable",
        message:
          "This server has no usable Cloudflare Access service credential for that HTTPS origin. Ask the server administrator to check its gateway configuration.",
      });
    }
    return HttpClient.transform(httpClient, (response) =>
      response.pipe(
        Effect.provideService(FetchHttpClient.Fetch, authorized),
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      ),
    );
  });
});

const isPeerLinkError = Schema.is(PeerLinkError);

/** What answers through a gateway may be the gateway, so its own text and causes stay out. */
const gatewayError =
  (urls: ReadonlyArray<string>) =>
  <E>(error: E): E | PeerLinkError => {
    if (!isPeerLinkError(error)) return error;
    if (error.reason === "not_a_t3_environment") {
      return new PeerLinkError({
        reason: "gateway_auth_unavailable",
        message: `${urls[0]} did not return a T3 descriptor through the configured gateway. Ask the administrator to check the service credential and the target address.`,
      });
    }
    if (error.cause === undefined) return error;
    const { reason, message, answeredAs } = error;
    return new PeerLinkError({ reason, message, ...(answeredAs !== undefined && { answeredAs }) });
  };

export const make = Effect.fn("PeerLinkGateway.make")(function* (
  httpClient: HttpClient.HttpClient,
  fetch: typeof globalThis.fetch,
) {
  const clientFor = yield* makeGatewayTransport(httpClient, fetch);
  const via =
    (gateway: PeerLinkGateway | undefined, urls: ReadonlyArray<string>) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E | PeerLinkError, R> =>
      gateway !== "cloudflare-access"
        ? effect
        : Effect.flatMap(clientFor(gateway, urls), (client) =>
            effect.pipe(Effect.provideService(Client, client), Effect.mapError(gatewayError(urls))),
          );
  return {
    clientFor,
    route: (direct: HttpClient.HttpClient) =>
      HttpClient.transform(direct, (effect, request) =>
        Effect.flatMap(Client, (client) =>
          client === undefined ? effect : client.execute(request),
        ),
      ),
    linking: <A, E, R>(effect: Effect.Effect<A, E, R>, input: PeerLinkCreateInput) =>
      effect.pipe(via(input.gateway, [input.url, ...(input.alternateUrls ?? [])])),
    /** Revoking is best effort, so a stored gateway that is no longer configured revokes nothing. */
    viaStored:
      (row: { readonly gateway: string; readonly urls_json: string }) =>
      <E, R>(revoke: Effect.Effect<boolean, E, R>) =>
        row.gateway !== "cloudflare-access"
          ? revoke.pipe(Effect.provideService(Client, undefined))
          : decodeUrls(row.urls_json).pipe(
              Effect.flatMap((urls) => revoke.pipe(via(row.gateway as PeerLinkGateway, urls))),
              Effect.orElseSucceed(() => false),
            ),
    reporting: <R>(
      effect: Effect.Effect<PeerLinkSummary, never, R>,
      link: PeerLink,
      now: DateTime.Utc,
    ) =>
      // An expired link needs no route, and its status must not depend on the gateway.
      DateTime.isLessThanOrEqualTo(link.expiresAt, now)
        ? effect
        : effect.pipe(
            Effect.map((summary) =>
              link.gateway !== undefined && summary.status === "unreachable"
                ? { ...summary, lastError: UNANSWERED }
                : summary,
            ),
            via(link.gateway, link.urls),
            Effect.catch((error) =>
              Effect.succeed<PeerLinkSummary>({
                ...link,
                status: "unreachable",
                lastError: error.message,
              }),
            ),
          ),
  };
});

const decodeUrls = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Schema.String)));

const UNANSWERED =
  "The peer did not answer through the configured gateway. Check the target and service authorization.";

export const silent = (link: PeerLink) => ({
  reason: "unreachable" as const,
  message: `${link.label} did not answer through the configured gateway. Check the target and service authorization.`,
  label: link.label,
  urls: link.urls,
});

export const hidePeerText = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flatMap(Client, (client) =>
    client === undefined
      ? effect
      : effect.pipe(
          Effect.mapError((error) =>
            isPeerLinkError(error) && error.reason === "pairing_rejected"
              ? new PeerLinkError({
                  reason: "pairing_rejected",
                  message:
                    "The peer refused the link pairing code. Check its access level and request a new code if needed.",
                })
              : error,
          ),
        ),
  );

export const checkSame = (current: PeerLink, input: PeerLinkCreateInput) =>
  (current.gateway ?? "direct") === (input.gateway ?? "direct")
    ? Effect.void
    : Effect.fail(
        new PeerLinkError({
          reason: "pairing_rejected",
          message:
            "That environment is already linked using another connection method. Link it individually to change the method.",
        }),
      );

export const checkPairingCodes = (peer: {
  readonly label: string;
  readonly capabilities: { readonly peerLinkPairingCodes?: boolean | undefined };
}) =>
  Effect.flatMap(Client, (client) =>
    client === undefined || peer.capabilities.peerLinkPairingCodes === true
      ? Effect.void
      : Effect.fail(
          new PeerLinkError({
            reason: "incompatible",
            message: `${peer.label} does not advertise dedicated peer-link pairing codes. Update it before linking through a gateway.`,
          }),
        ),
  );
