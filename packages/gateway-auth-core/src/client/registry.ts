// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- Native probe deadlines guard the platform fetch, including outside Effect.
import { secureOrigin } from "../core/secureOrigin.ts";
import type { GatewayAuth, GatewayResponse } from "./GatewayAuth.ts";

export function createGatewayRegistry<Message>(
  gateways: ReadonlyArray<GatewayAuth<Message>>,
  fetchProbe: (
    url: string,
    options: { headers: Record<string, string>; redirect: "manual"; signal: AbortSignal },
  ) => Promise<GatewayResponse>,
) {
  async function session(url: string) {
    for (const gateway of gateways) {
      const expiresAt = await gateway.expiry(url);
      if (expiresAt !== null) return { gateway, expiresAt };
    }
    return null;
  }

  function headers(url: string): Record<string, string> {
    for (const gateway of gateways) {
      const values = gateway.headers(url);
      if (Object.keys(values).length > 0) return values;
    }
    return {};
  }

  async function probe(
    url: string,
    options?: { readonly tryTransportWithExpiredSession?: boolean },
  ): Promise<GatewayAuth<Message> | null> {
    const origin = secureOrigin(url);
    if (!origin) return null;
    const available = gateways.filter((gateway) => gateway.supports(origin));
    if (available.length === 0) return null;
    const saved = await session(origin);
    const expiredGateway = saved && saved.expiresAt <= Date.now() ? saved.gateway : null;
    if (expiredGateway && !options?.tryTransportWithExpiredSession) return expiredGateway;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const response = await fetchProbe(`${origin}/.well-known/t3/environment`, {
        headers: headers(origin),
        redirect: "manual",
        signal: controller.signal,
      });
      return (
        available.find((gateway) => gateway.detect(response)) ??
        (response.status === 200 ? null : expiredGateway)
      );
    } catch {
      return expiredGateway;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    available: () => gateways.filter((gateway) => gateway.isAvailable()),
    session,
    probe,
    headers,
    async loadHeaders(url: string) {
      const saved = await session(url);
      return saved?.gateway.headers(url) ?? {};
    },
    async cookies(url: string) {
      const saved = await session(url);
      return saved ? saved.gateway.cookies(url) : false;
    },
    async forget(url: string) {
      for (const gateway of gateways) await gateway.forget(url);
    },
    isCallback: (url: string) => gateways.some((gateway) => gateway.isCallback(url)),
  };
}
