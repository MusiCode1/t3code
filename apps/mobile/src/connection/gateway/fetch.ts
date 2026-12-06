import type { fetch as expoFetch } from "expo/fetch";
import { gatewayAuth } from "./registry";

function inputUrl(input: Parameters<typeof expoFetch>[0]) {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

export const gatewayFetch: typeof expoFetch = async (input, options) => {
  const values = await gatewayAuth.loadHeaders(inputUrl(input));
  const { fetch } = await import("expo/fetch");
  if (Object.keys(values).length === 0) return fetch(input, options);
  const inputHeaders =
    typeof input !== "string" && !(input instanceof URL) ? input.headers : undefined;
  const headers = new Headers(options?.headers ?? inputHeaders);
  for (const [name, value] of Object.entries(values)) headers.set(name, value);
  return fetch(input, { ...options, headers, redirect: "error" });
};

export const environmentFetch: typeof fetch = async (input, options) => {
  const values = await gatewayAuth.loadHeaders(inputUrl(input));
  return Object.keys(values).length > 0 ? gatewayFetch(input, options) : fetch(input, options);
};
