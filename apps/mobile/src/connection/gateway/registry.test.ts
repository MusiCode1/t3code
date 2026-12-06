import { msg } from "gt-react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { GatewayAuth } from "./GatewayAuth";
import { createGatewayRegistry } from "./registry";

const now = 1_800_000_000_000;
const baseUrl = "https://gateway.example.test";
const otherUrl = "https://direct.example.test";

function provider(expiry: number | null): GatewayAuth {
  return {
    supports: () => true,
    detect: (response) => response.headers.has("x-test-gateway"),
    expiry: async (url) => (url.startsWith(baseUrl) ? expiry : null),
    headers: (url): Record<string, string> =>
      url.startsWith(baseUrl) && expiry !== null && expiry > now
        ? { "x-test-gateway": "fixture" }
        : {},
    cookies: vi.fn(async () => true),
    forget: vi.fn(async () => {}),
    isCallback: () => false,
    signIn: async (url, approve, pair) =>
      (await approve("fixture")) ? pair(url, "fixture") : null,
    messages: { title: msg("Sign in"), code: () => msg("Code"), error: msg("Could not sign in.") },
  };
}

describe("gateway registry", () => {
  beforeEach(() => vi.setSystemTime(now));
  afterEach(() => vi.useRealTimers());

  it("finds the adapter that recognizes a challenge", async () => {
    const first = { ...provider(null), detect: () => false };
    const matching = provider(null);
    const fetch = vi.fn(async () => new Response(null, { headers: { "x-test-gateway": "" } }));
    const registry = createGatewayRegistry([first, matching], fetch);
    expect(await registry.probe(baseUrl)).toBe(matching);
    expect(fetch).toHaveBeenCalledWith(
      `${baseUrl}/.well-known/t3/environment`,
      expect.objectContaining({ redirect: "manual" }),
    );
  });

  it("uses only the adapter with a saved grant for headers and cookies", async () => {
    const first = provider(null);
    const matching = provider(now + 60_000);
    const registry = createGatewayRegistry([first, matching]);
    expect(await registry.loadHeaders(baseUrl)).toEqual({ "x-test-gateway": "fixture" });
    expect(registry.headers(baseUrl)).toEqual({ "x-test-gateway": "fixture" });
    expect(await registry.cookies(baseUrl)).toBe(true);
    expect(first.cookies).not.toHaveBeenCalled();
    expect(matching.cookies).toHaveBeenCalledWith(baseUrl);
    expect(await registry.loadHeaders(otherUrl)).toEqual({});
    expect(await registry.cookies(otherUrl)).toBe(false);
    await registry.forget(baseUrl);
    expect(matching.forget).toHaveBeenCalledWith(baseUrl);
  });

  it("selects an expired grant for reconnect without sending its credentials", async () => {
    const expired = provider(now - 60_000);
    const fetch = vi.fn();
    const registry = createGatewayRegistry([expired], fetch);
    expect(await registry.probe(baseUrl)).toBe(expired);
    expect(fetch).not.toHaveBeenCalled();
    expect(await registry.loadHeaders(baseUrl)).toEqual({});
  });
});
