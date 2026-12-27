import { PeerLinkError } from "@t3tools/contracts/peerLink";
import type { PeerLinkGateway } from "@t3tools/contracts/peerLink";
// fork(gateway-auth): compose the outbound provider for server-to-server peer links.
import { serviceAuthFromConfig } from "@t3tools/gateway-auth-cloudflare/server/service-auth";
import { secureOrigin } from "@t3tools/gateway-auth-core/core";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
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

export const makeGatewayTransport = Effect.fn("PeerLinkGateway.makeTransport")(function* (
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
