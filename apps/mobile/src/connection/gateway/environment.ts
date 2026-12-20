import {
  connectionRoutes,
  routeHttpBaseUrl,
  type ConnectionCatalogEntry,
  type ConnectionRoute,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";
import type * as Option from "effect/Option";

import { secureOrigin, type GatewayAuth } from "./GatewayAuth";
import { forgetClientCertificate, gatewayAuth, probeGatewayTransport } from "../../lib/gateway";

interface EnvironmentGatewayContext {
  readonly entry: ConnectionCatalogEntry | null;
  readonly connected: boolean;
  readonly connectedUrl: string | null;
}

export function gatewayRouteOrigin(route: ConnectionRoute) {
  const url = routeHttpBaseUrl(route);
  return url === null ? null : secureOrigin(url);
}

function gatewayOrigins(entry: ConnectionCatalogEntry) {
  const origins = new Set<string>();
  for (const route of connectionRoutes(entry)) {
    const origin = gatewayRouteOrigin(route);
    if (origin !== null) origins.add(origin);
  }
  return origins;
}

export async function forgetRemovedGatewayCertificates(
  before: Iterable<ConnectionCatalogEntry>,
  remaining: Iterable<ConnectionCatalogEntry>,
) {
  const removed = new Set<string>();
  for (const entry of before) {
    for (const origin of gatewayOrigins(entry)) removed.add(origin);
  }
  for (const entry of remaining) {
    for (const origin of gatewayOrigins(entry)) removed.delete(origin);
  }
  await Promise.all(
    [...removed].map((origin) => forgetClientCertificate(origin)),
  );
}

export function preparedGatewayUrl(prepared: Option.Option<PreparedConnection>) {
  return prepared._tag === "Some" && prepared.value.target._tag === "BearerConnectionTarget"
    ? prepared.value.httpBaseUrl
    : null;
}

// fork(gateway-auth): Use the provider registry for saved environment probes, reconnect and credential cleanup.
export async function findEnvironmentGateway({
  entry,
  connected,
  connectedUrl,
}: EnvironmentGatewayContext) {
  if (!entry) return null;
  const origins = gatewayOrigins(entry);
  const preferred = connectedUrl && secureOrigin(connectedUrl);

  if (preferred && origins.delete(preferred)) {
    const session = await gatewayAuth.session(preferred);
    if (session) return { ...session, url: preferred, canReconnect: true };
  }

  for (const url of origins) {
    const session = await gatewayAuth.session(url);
    if (session) return { ...session, url, canReconnect: !connected };
  }
  return null;
}

export async function reconnectEnvironmentGateway<A>(
  context: EnvironmentGatewayContext,
  handlers: {
    readonly approveCode: (provider: GatewayAuth, code: string) => Promise<boolean>;
    readonly pair: (origin: string, credential: string) => Promise<A | null>;
    readonly onSignInError: (provider: GatewayAuth) => void;
  },
): Promise<boolean> {
  const route = await findEnvironmentGateway(context);
  if (!route?.canReconnect) return false;
  const provider = await probeGatewayTransport(route.url);
  if (!provider) return false;
  await provider
    .signIn(route.url, (code) => handlers.approveCode(provider, code), handlers.pair)
    .catch(() => handlers.onSignInError(provider));
  return true;
}

export async function forgetEnvironmentGateways(
  entry: ConnectionCatalogEntry | null,
  remaining: ReadonlyArray<ConnectionCatalogEntry>,
) {
  if (entry) {
    await Promise.all([
      forgetRemovedGatewayCertificates([entry], remaining),
      ...[...gatewayOrigins(entry)].map(gatewayAuth.forget),
    ]);
  }
}
