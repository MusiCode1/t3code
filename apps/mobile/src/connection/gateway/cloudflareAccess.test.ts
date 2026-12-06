import { describe, expect, it } from "vite-plus/test";

import { callbackPayload, isAccessResponse } from "./cloudflareAccess";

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
