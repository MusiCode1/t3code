// oxlint-disable effecttsgo/global-date -- This client adapter also runs outside Effect.
import type { GatewayAuth, GatewayResponse } from "@t3tools/gateway-auth-core/client/contract";
import { handoffPath, secureOrigin } from "@t3tools/gateway-auth-core/core";
import { cloudflareAccessCallback as callback, cloudflareAccessId } from "../shared/definition.ts";
import type { AccessHandoffPorts } from "./AccessHandoffPorts.ts";
export const accessTokenHeader = "cf-access-token";

export function accessTokenExpiry(token: string): number {
  try {
    const value = token.split(".")[1];
    if (!value) return 0;
    const { exp } = JSON.parse(atob(value.replaceAll("-", "+").replaceAll("_", "/")));
    return typeof exp === "number" && Number.isFinite(exp) ? exp * 1000 : 0;
  } catch {
    return 0;
  }
}

async function storageKey(origin: string, platform: AccessHandoffPorts) {
  return `access.${await platform.sha256(origin)}`;
}

export function isAccessResponse(response: GatewayResponse): boolean {
  const location = response.headers.get("location") ?? response.url;
  try {
    const target = new URL(location, response.url || undefined);
    if (
      target.protocol === "https:" &&
      target.hostname.endsWith(".cloudflareaccess.com") &&
      target.pathname.startsWith("/cdn-cgi/access/")
    )
      return true;
  } catch {
    // Relative or missing locations alone do not identify Access.
  }
  return (
    (response.status === 401 || response.status === 403) &&
    (response.headers.get("www-authenticate")?.toLowerCase().startsWith("cloudflare-access") ===
      true ||
      response.headers.has("cf-access-aud"))
  );
}

function matchesCallback(target: URL) {
  return (
    `${target.protocol}//${target.host}${target.pathname}` === callback &&
    !target.username &&
    !target.password
  );
}

export function isCloudflareAccessCallback(url: string) {
  try {
    return matchesCallback(new URL(url));
  } catch {
    return false;
  }
}

export function callbackPayload(url: string, state: string): string | null {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return null;
  }
  const payload = target.searchParams.get("payload");
  return matchesCallback(target) &&
    target.searchParams.getAll("state").length === 1 &&
    target.searchParams.get("state") === state &&
    target.searchParams.getAll("payload").length === 1 &&
    payload &&
    /^[\w.-]{1,32768}$/.test(payload)
    ? payload
    : null;
}

export function createCloudflareAccess<Message>(
  native: AccessHandoffPorts | null,
  messages: GatewayAuth<Message>["messages"],
): GatewayAuth<Message> {
  const configured = new Map<string, string | null>();
  let signingIn: { readonly origin: string; forgotten: boolean } | null = null;

  async function setGrant(
    origin: string,
    key: string,
    token: string | null,
    platform: AccessHandoffPorts,
  ): Promise<void> {
    configured.set(origin, token);
    platform.setTransportToken(origin, token, token ? accessTokenExpiry(token) : 0);
    if (token) await platform.store(key, token);
    else await platform.remove(key);
    await platform.setWebViewCookie(origin, token, token ? accessTokenExpiry(token) : 0);
  }

  async function getAccessToken(url: string): Promise<string | null> {
    const origin = native && secureOrigin(url);
    if (!origin || !native) return null;
    if (!configured.has(origin)) {
      const token = await native.load(await storageKey(origin, native));
      if (!configured.has(origin)) {
        configured.set(origin, token);
        const expiresAt = token ? accessTokenExpiry(token) : 0;
        native.setTransportToken(origin, token, expiresAt);
        if (token) {
          // Stream WebViews also wait for an explicit cookie sync before their first socket.
          await native.setWebViewCookie(origin, token, expiresAt).catch(() => undefined);
        }
      }
    }
    const token = configured.get(origin);
    return token && accessTokenExpiry(token) > Date.now() ? token : null;
  }

  function cachedAccessHeaders(url: string): Record<string, string> {
    const origin = secureOrigin(url);
    const token = origin && configured.get(origin);
    return token && accessTokenExpiry(token) > Date.now() ? { [accessTokenHeader]: token } : {};
  }

  async function hasAccessSession(url: string): Promise<boolean> {
    const origin = native && secureOrigin(url);
    if (!origin) return false;
    await getAccessToken(origin);
    return Boolean(configured.get(origin));
  }

  async function accessSessionExpiry(url: string): Promise<number | null> {
    const origin = native && secureOrigin(url);
    if (!origin) return null;
    await getAccessToken(origin);
    const token = configured.get(origin);
    return token ? accessTokenExpiry(token) : null;
  }

  async function syncAccessCookie(url: string): Promise<boolean> {
    const origin = native && secureOrigin(url);
    if (!origin || !native) return false;
    const token = await getAccessToken(origin);
    if (!configured.get(origin)) return false;
    await native.setWebViewCookie(origin, token, token ? accessTokenExpiry(token) : 0);
    return true;
  }

  async function signInWithAccess<A>(
    url: string,
    approveCode: (code: string) => Promise<boolean>,
    pair: (origin: string, credential: string) => Promise<A | null>,
  ): Promise<A | null> {
    const origin = secureOrigin(url);
    if (!native || !origin || signingIn) return null;
    const attempt = { origin, forgotten: false };
    signingIn = attempt;
    try {
      const { pub, state } = native.start();
      const code = (await native.sha256(`${pub}.${state}`)).slice(0, 6).toUpperCase();
      if (!(await approveCode(code))) return null;
      const endpoint = `${origin}${handoffPath}?${new URLSearchParams({ pub, state })}`;
      const result = await native.openBrowser(endpoint, callback);
      if (!result) return null;
      const payload = callbackPayload(result, state);
      if (!payload) throw new Error("Invalid Access callback");
      const { pairingCredential, accessToken } = JSON.parse(native.decrypt(state, payload));
      if (
        typeof pairingCredential !== "string" ||
        !pairingCredential ||
        typeof accessToken !== "string" ||
        !/^[\w.-]+$/.test(accessToken) ||
        accessTokenExpiry(accessToken) <= Date.now()
      )
        throw new Error("Invalid Access credentials");
      await getAccessToken(origin);
      // Removing the environment mid-flight discards this sign-in and any grant before it.
      if (attempt.forgotten) return null;
      const previous = configured.get(origin) ?? null;
      const key = await storageKey(origin, native);
      await native.store(key, accessToken);
      configured.set(origin, accessToken);
      let committed = false;
      try {
        native.setTransportToken(origin, accessToken, accessTokenExpiry(accessToken));
        await native.setWebViewCookie(origin, accessToken, accessTokenExpiry(accessToken));
        if (attempt.forgotten) return null;
        const paired = await pair(origin, pairingCredential);
        if (paired === null) return null;
        committed = true;
        return paired;
      } finally {
        if (!committed && !attempt.forgotten) await setGrant(origin, key, previous, native);
        // Checked last: the removal can also land while the previous grant is being restored.
        if (attempt.forgotten) await setGrant(origin, key, null, native);
      }
    } finally {
      try {
        native.cancel();
      } finally {
        signingIn = null;
      }
    }
  }

  async function forgetAccessSession(url: string): Promise<void> {
    const origin = native && secureOrigin(url);
    if (!origin || !native) return;
    if (signingIn?.origin === origin) signingIn.forgotten = true;
    if (!(await hasAccessSession(origin))) return;
    await setGrant(origin, await storageKey(origin, native), null, native);
  }

  return {
    id: cloudflareAccessId,
    isAvailable: () => native !== null,
    supports: (url) => native !== null && secureOrigin(url) !== null,
    detect: isAccessResponse,
    signIn: signInWithAccess,
    headers: cachedAccessHeaders,
    cookies: syncAccessCookie,
    expiry: accessSessionExpiry,
    forget: forgetAccessSession,
    isCallback: isCloudflareAccessCallback,
    messages,
  };
}
