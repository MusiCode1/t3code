import type { fetch as expoFetch } from "expo/fetch";
import { accessHandoffNative as native, type AccessHandoffNative } from "./accessHandoffNative";

const callback = "t3code://cloudflare-access/callback";
const tokenHeader = "cf-access-token";
const configured = new Map<string, string | null>();
let browserOpen = false;

function secureOrigin(url: string): string | null {
  try {
    const target = new URL(url);
    if (target.username || target.password) return null;
    if (target.protocol === "https:") return target.origin;
    if (target.protocol === "wss:") return `https://${target.host}`;
  } catch {
    return null;
  }
  return null;
}

function expiry(token: string): number {
  try {
    const value = token.split(".")[1];
    if (!value) return 0;
    const { exp } = JSON.parse(atob(value.replaceAll("-", "+").replaceAll("_", "/")));
    return typeof exp === "number" && Number.isFinite(exp) ? exp * 1000 : 0;
  } catch {
    return 0;
  }
}

async function storageKey(origin: string, platform: AccessHandoffNative) {
  return `access.${await platform.sha256(origin)}`;
}

export async function getAccessToken(url: string): Promise<string | null> {
  const origin = native && secureOrigin(url);
  if (!origin || !native) return null;
  if (!configured.has(origin)) {
    const token = await native.load(await storageKey(origin, native));
    if (!configured.has(origin)) {
      configured.set(origin, token);
      const expiresAt = token ? expiry(token) : 0;
      native.setTransportToken(origin, token, expiresAt);
      if (token) {
        // Stream WebViews also wait for an explicit cookie sync before their first socket.
        await native.setWebViewCookie(origin, token, expiresAt).catch(() => undefined);
      }
    }
  }
  const token = configured.get(origin);
  return token && expiry(token) > Date.now() ? token : null;
}

export function cachedAccessHeaders(url: string): Record<string, string> {
  const origin = secureOrigin(url);
  const token = origin && configured.get(origin);
  return token && expiry(token) > Date.now() ? { [tokenHeader]: token } : {};
}

export async function hasAccessSession(url: string): Promise<boolean> {
  const origin = native && secureOrigin(url);
  if (!origin) return false;
  await getAccessToken(origin);
  return Boolean(configured.get(origin));
}

export async function accessSessionExpiry(url: string): Promise<number | null> {
  const origin = native && secureOrigin(url);
  if (!origin) return null;
  await getAccessToken(origin);
  const token = configured.get(origin);
  return token ? expiry(token) : null;
}

export async function syncAccessCookie(url: string): Promise<void> {
  const origin = native && secureOrigin(url);
  if (!origin || !native) return;
  const token = await getAccessToken(origin);
  if (configured.get(origin))
    await native.setWebViewCookie(origin, token, token ? expiry(token) : 0);
}

export async function accessFetch(
  input: Parameters<typeof expoFetch>[0],
  options?: Parameters<typeof expoFetch>[1],
) {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const token = await getAccessToken(url);
  const { fetch: nativeFetch } = await import("expo/fetch");
  if (!token) return nativeFetch(input, options);
  const inputHeaders =
    typeof input !== "string" && !(input instanceof URL) ? input.headers : undefined;
  const headers = new Headers(options?.headers ?? inputHeaders);
  headers.set(tokenHeader, token);
  return nativeFetch(input, { ...options, headers, redirect: "error" });
}

export const environmentFetch: typeof fetch = async (input, options) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  return (await getAccessToken(url)) ? accessFetch(input, options) : fetch(input, options);
};

export function isAccessResponse(response: Pick<Response, "headers" | "status" | "url">): boolean {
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

export async function probeAccess(url: string): Promise<boolean> {
  const origin = native && secureOrigin(url);
  if (!origin) return false;
  if ((await hasAccessSession(origin)) && !(await getAccessToken(origin))) return true;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const token = await getAccessToken(origin);
    const { fetch: nativeFetch } = await import("expo/fetch");
    const response = await nativeFetch(`${origin}/.well-known/t3/environment`, {
      ...(token ? { headers: { [tokenHeader]: token } } : {}),
      redirect: "manual",
      signal: controller.signal,
    });
    return isAccessResponse(response);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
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
  return `${target.protocol}//${target.host}${target.pathname}` === callback &&
    !target.username &&
    !target.password &&
    target.searchParams.getAll("state").length === 1 &&
    target.searchParams.get("state") === state &&
    target.searchParams.getAll("payload").length === 1 &&
    payload &&
    /^[\w.-]{1,32768}$/.test(payload)
    ? payload
    : null;
}

export async function signInWithAccess<A>(
  url: string,
  approveCode: (code: string) => Promise<boolean>,
  pair: (origin: string, credential: string) => Promise<A | null>,
): Promise<A | null> {
  const origin = secureOrigin(url);
  if (!native || !origin || browserOpen) return null;
  browserOpen = true;
  try {
    const { pub, state } = native.start();
    const code = (await native.sha256(`${pub}.${state}`)).slice(0, 6).toUpperCase();
    if (!(await approveCode(code))) return null;
    const endpoint = `${origin}/api/auth/cloudflare-access/handoff?${new URLSearchParams({ pub, state })}`;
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
      expiry(accessToken) <= Date.now()
    )
      throw new Error("Invalid Access credentials");
    await getAccessToken(origin);
    const previous = configured.get(origin) ?? null;
    const key = await storageKey(origin, native);
    await native.store(key, accessToken);
    configured.set(origin, accessToken);
    let committed = false;
    try {
      native.setTransportToken(origin, accessToken, expiry(accessToken));
      await native.setWebViewCookie(origin, accessToken, expiry(accessToken));
      const paired = await pair(origin, pairingCredential);
      if (paired === null) return null;
      committed = true;
      return paired;
    } finally {
      if (!committed) {
        configured.set(origin, previous);
        native.setTransportToken(origin, previous, previous ? expiry(previous) : 0);
        if (previous) await native.store(key, previous);
        else await native.remove(key);
        await native.setWebViewCookie(origin, previous, previous ? expiry(previous) : 0);
      }
    }
  } finally {
    native.cancel();
    browserOpen = false;
  }
}

export async function forgetAccessSession(url: string): Promise<void> {
  const origin = native && secureOrigin(url);
  if (!origin || !native || !(await hasAccessSession(origin))) return;
  await native.remove(await storageKey(origin, native));
  configured.set(origin, null);
  native.setTransportToken(origin, null, 0);
  await native.setWebViewCookie(origin, null, 0);
}
