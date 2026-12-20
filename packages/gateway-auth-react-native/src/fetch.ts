// oxlint-disable effecttsgo/global-fetch -- Keep native fetch for requests without gateway credentials.
import type { fetch as expoFetch } from "expo/fetch";

function inputUrl(input: Parameters<typeof expoFetch>[0]) {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

export function createGatewayFetch(registry: {
  readonly loadHeaders: (url: string) => Promise<Record<string, string>>;
}) {
  const request = async (
    input: Parameters<typeof expoFetch>[0],
    options: Parameters<typeof expoFetch>[1],
    values: Record<string, string>,
    beforeSend?: () => void,
  ) => {
    const { fetch } = await import("expo/fetch");
    beforeSend?.();
    if (Object.keys(values).length === 0) return fetch(input, options);
    const inputHeaders =
      typeof input !== "string" && !(input instanceof URL) ? input.headers : undefined;
    const headers = new Headers(options?.headers ?? inputHeaders);
    for (const [name, value] of Object.entries(values)) headers.set(name, value);
    return fetch(input, { ...options, headers, redirect: "error" });
  };

  const gateway = async (
    input: Parameters<typeof expoFetch>[0],
    options?: Parameters<typeof expoFetch>[1],
    beforeSend?: () => void,
  ) => request(input, options, await registry.loadHeaders(inputUrl(input)), beforeSend);

  const environment: typeof fetch = async (input, options) => {
    const values = await registry.loadHeaders(inputUrl(input));
    return Object.keys(values).length > 0 ? request(input, options, values) : fetch(input, options);
  };

  return { gateway, environment };
}
