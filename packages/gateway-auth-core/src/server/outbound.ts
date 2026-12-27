import { secureOrigin } from "../core/secureOrigin.ts";

export function bindGatewayFetch(
  fetch: typeof globalThis.fetch,
  origin: string,
  credentials: Readonly<Record<string, string>>,
): typeof globalThis.fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (secureOrigin(url) !== origin || URL.parse(url)?.protocol !== "https:") {
      throw new Error("The gateway request is outside its authorized HTTPS origin.");
    }
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    for (const [name, value] of Object.entries(credentials)) headers.set(name, value);
    return fetch(input, { ...init, headers, redirect: "manual" });
  };
}
