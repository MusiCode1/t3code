export { secureOrigin } from "./secureOrigin.ts";

export const handoffPath = "/api/auth/external/handoff";

/** Served by the web client's own origin; the gateway's server returns the sign-in there. */
export const webCallbackPath = "/api/auth/external/web-callback";
export const webOriginParam = "web_origin";
export const webHandoffChannel = "t3-gateway-handoff";

type WebHandoffResult =
  | { readonly kind: "delivered"; readonly payload: string }
  | { readonly kind: "denied" };

// The result travels in the fragment, so neither server nor proxy logs it.
export function webCallbackUrl(origin: string, state: string, result: WebHandoffResult) {
  const value = result.kind === "delivered" ? `payload=${result.payload}` : "denied=1";
  return `${origin}${webCallbackPath}#state=${state}&${value}`;
}

export function readWebCallback(fragment: unknown, state: string): WebHandoffResult | null {
  if (typeof fragment !== "string") return null;
  const params = new URLSearchParams(fragment);
  if (params.get("state") !== state) return null;
  const payload = params.get("payload");
  if (payload !== null && /^[\w.-]{1,32768}$/.test(payload)) return { kind: "delivered", payload };
  return params.get("denied") === "1" ? { kind: "denied" } : null;
}
