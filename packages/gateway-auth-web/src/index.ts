import { createGatewayOrigins } from "./gatewayOrigins.ts";
import { createWebAccess } from "./webAccess.ts";

const browserStorage = {
  getItem: (key: string) => window.localStorage.getItem(key),
  setItem: (key: string, value: string) => window.localStorage.setItem(key, value),
};

const origins = createGatewayOrigins(browserStorage);

export const webGatewayAccess = createWebAccess(origins);

/** Whether a request to this URL must carry the gateway's cookie. */
export const usesGatewayCookie = (url: string) => origins.covers(url);

/** Sends the gateway cookie with this page's requests to signed-in gateway origins. */
export function installGatewayTransport() {
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key === origins.storageKey) origins.reload();
  });
  const fetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return fetch(input, origins.covers(url) ? { ...init, credentials: "include" } : init);
  };
}
