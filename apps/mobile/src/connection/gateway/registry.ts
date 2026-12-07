import type { fetch as expoFetch } from "expo/fetch";
import * as Context from "effect/Context";
import { secureOrigin, type GatewayAuth, type GatewayResponse } from "./GatewayAuth";

export function createGatewayRegistry(
  gateways: ReadonlyArray<GatewayAuth>,
  fetchProbe: (
    url: string,
    options: Parameters<typeof expoFetch>[1],
  ) => Promise<GatewayResponse> = async (input, options) => {
    const { fetch } = await import("expo/fetch");
    return fetch(input, options);
  },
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

  async function probe(url: string): Promise<GatewayAuth | null> {
    const origin = secureOrigin(url);
    if (!origin) return null;
    const available = gateways.filter((gateway) => gateway.supports(origin));
    if (available.length === 0) return null;
    const saved = await session(origin);
    if (saved && saved.expiresAt <= Date.now()) return saved.gateway;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const response = await fetchProbe(`${origin}/.well-known/t3/environment`, {
        headers: headers(origin),
        redirect: "manual",
        signal: controller.signal,
      });
      return available.find((gateway) => gateway.detect(response)) ?? null;
    } catch {
      return null;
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

export class GatewayRegistry extends Context.Service<
  GatewayRegistry,
  ReturnType<typeof createGatewayRegistry>
>()("@t3tools/mobile/connection/gateway/registry/GatewayRegistry") {}
