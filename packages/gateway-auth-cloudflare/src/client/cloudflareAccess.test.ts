import { describe, expect, it, vi } from "vite-plus/test";

import type { AccessHandoffPorts } from "./AccessHandoffPorts.ts";
import { callbackPayload, createCloudflareAccess, isAccessResponse } from "./cloudflareAccess.ts";

describe("Access handoff", () => {
  it("recognizes the Access sign-in redirect and explicitly marked refusals", () => {
    expect(
      isAccessResponse(
        new Response(null, {
          status: 302,
          headers: { location: "https://team.cloudflareaccess.com/cdn-cgi/access/login/host" },
        }),
      ),
    ).toBe(true);
    expect(
      isAccessResponse(
        new Response(null, {
          status: 403,
          headers: { "cf-access-aud": "test-audience" },
        }),
      ),
    ).toBe(true);
    expect(
      isAccessResponse(
        new Response(null, {
          status: 302,
          headers: { location: "https://team.cloudflareaccess.com.example/cdn-cgi/access/login" },
        }),
      ),
    ).toBe(false);
    expect(isAccessResponse(new Response(null, { status: 401 }))).toBe(false);
  });

  it("requires the exact callback destination and pending state", () => {
    const callback = "t3code://cloudflare-access/callback?payload=key.iv.body";
    expect(callbackPayload(`${callback}&state=valid`, "valid")).toBe("key.iv.body");
    expect(callbackPayload(`${callback}&state=other`, "valid")).toBeNull();
    expect(callbackPayload(`${callback}&state=valid&state=other`, "valid")).toBeNull();
    expect(
      callbackPayload(callback.replace("t3code:", "https:") + "&state=valid", "valid"),
    ).toBeNull();
    expect(callbackPayload("invalid", "valid")).toBeNull();
  });
});

describe("Access grant during sign-in", () => {
  const origin = "https://gateway.example.test";
  const key = `access.sha:${origin}`;
  const grant = (id: string) =>
    `header.${Buffer.from(JSON.stringify({ id, exp: 4_000_000_000 })).toString("base64url")}.sig`;
  const previous = grant("previous");
  const next = grant("next");

  function setup(stored: string | null = previous) {
    const secure = new Map<string, string>(stored ? [[key, stored]] : []);
    const transport = new Map<string, string | null>();
    const cookies = new Map<string, string | null>();
    const openBrowser = vi.fn<AccessHandoffPorts["openBrowser"]>(
      async () => "t3code://cloudflare-access/callback?state=state&payload=key.iv.body",
    );
    const native: AccessHandoffPorts = {
      start: () => ({ pub: "pub", state: "state" }),
      cancel: () => undefined,
      decrypt: () => JSON.stringify({ pairingCredential: "credential", accessToken: next }),
      setTransportToken: (url, token) => void transport.set(url, token),
      setWebViewCookie: async (url, token) => void cookies.set(url, token),
      sha256: async (value) => `sha:${value}`,
      load: async (id) => secure.get(id) ?? null,
      store: vi.fn(async (id, value) => void secure.set(id, value)),
      remove: async (id) => void secure.delete(id),
      openBrowser,
    };
    const access = createCloudflareAccess(native, { title: "", code: () => "", error: "" });
    const expectGrant = (token: string | null) => {
      expect(secure.get(key) ?? null).toBe(token);
      expect(transport.get(origin) ?? null).toBe(token);
      expect(cookies.get(origin) ?? null).toBe(token);
      expect(access.headers(origin)).toEqual(token ? { "cf-access-token": token } : {});
    };
    return { access, native, openBrowser, expectGrant };
  }
  const approve = async () => true;

  it("keeps the new grant after pairing and restores the previous one when pairing fails", async () => {
    const failed = setup();
    await expect(
      failed.access.signIn(origin, approve, () => Promise.reject(new Error("refused"))),
    ).rejects.toThrow("refused");
    failed.expectGrant(previous);

    const paired = setup();
    expect(await paired.access.signIn(origin, approve, async () => "paired")).toBe("paired");
    paired.expectGrant(next);
  });

  it.each([
    ["fails", () => Promise.reject(new Error("refused"))],
    ["is refused", () => Promise.resolve(null)],
    ["succeeds", () => Promise.resolve("paired")],
  ] as const)("keeps no grant when removed before pairing %s", async (_outcome, settle) => {
    const { access, expectGrant } = setup();
    await access
      .signIn<string>(origin, approve, async () => {
        await access.forget(origin);
        return settle();
      })
      .catch(() => null);
    expectGrant(null);
    expect(await access.expiry(origin)).toBeNull();
  });

  it("keeps no grant when removed while the previous one is being restored", async () => {
    const { access, native, expectGrant } = setup();
    const store = vi.mocked(native.store);
    const write = store.getMockImplementation()!;
    store.mockImplementation(async (id, value) => {
      if (value === previous) await access.forget(origin);
      await write(id, value);
    });
    expect(await access.signIn(origin, approve, async () => null)).toBeNull();
    expectGrant(null);
  });

  it.each([previous, null])(
    "does not pair when removed in the browser (stored: %s)",
    async (stored) => {
      const { access, openBrowser, expectGrant } = setup(stored);
      const pair = vi.fn(async () => "paired");
      const answer = openBrowser.getMockImplementation()!;
      openBrowser.mockImplementationOnce(async (...args) => {
        await access.forget(origin);
        return answer(...args);
      });
      expect(await access.signIn(origin, approve, pair)).toBeNull();
      expect(pair).not.toHaveBeenCalled();
      expectGrant(null);

      // A later sign-in to the same address is a new attempt.
      expect(await access.signIn(origin, approve, pair)).toBe("paired");
      expectGrant(next);
    },
  );

  it("leaves a sign-in alone when another environment is removed", async () => {
    const { access, expectGrant } = setup();
    await access.signIn(origin, approve, async () => {
      await access.forget("https://other.example.test");
      return "paired";
    });
    expectGrant(next);
  });
});
