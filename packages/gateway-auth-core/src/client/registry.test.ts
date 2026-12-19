import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { GatewayAuth } from "./GatewayAuth.ts";
import { createGatewayRegistry } from "./registry.ts";

const now = 1_800_000_000_000;
const baseUrl = "https://gateway.example.test";
const otherUrl = "https://direct.example.test";

function provider(expiry: number | null): GatewayAuth {
  return {
    id: "test-gateway",
    isAvailable: () => true,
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
    messages: { title: "Sign in", code: () => "Code", error: "Could not sign in." },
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

  it("lists only adapters supported on the device", () => {
    const unavailable = { ...provider(null), isAvailable: () => false };
    const available = provider(null);
    const registry = createGatewayRegistry([unavailable, available], vi.fn());
    expect(registry.available()).toEqual([available]);
  });

  it("probes a gateway with its active grant so the code flow can reach the server", async () => {
    const fetch = vi.fn(async () => new Response(null));
    const registry = createGatewayRegistry([provider(now + 60_000)], fetch);
    expect(await registry.probe(baseUrl)).toBeNull();
    expect(fetch).toHaveBeenCalledWith(
      `${baseUrl}/.well-known/t3/environment`,
      expect.objectContaining({ headers: { "x-test-gateway": "fixture" } }),
    );
  });

  it("uses only the adapter with a saved grant for headers and cookies", async () => {
    const first = provider(null);
    const matching = provider(now + 60_000);
    const registry = createGatewayRegistry([first, matching], vi.fn());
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

  it("lets a working TLS credential reach pairing with an expired grant and keeps Access as fallback", async () => {
    const expired = provider(now - 60_000);
    const fetch = vi.fn(async () => new Response(null));
    const registry = createGatewayRegistry([expired], fetch);
    const options = { tryTransportWithExpiredSession: true };
    expect(await registry.probe(baseUrl, options)).toBeNull();
    expect(fetch).toHaveBeenLastCalledWith(
      `${baseUrl}/.well-known/t3/environment`,
      expect.objectContaining({ headers: {} }),
    );
    fetch.mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect(await registry.probe(baseUrl, options)).toBe(expired);
    fetch.mockRejectedValueOnce(new Error("network disconnected"));
    expect(await registry.probe(baseUrl, options)).toBe(expired);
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
