import { secureOrigin } from "./secureOrigin.ts";

/** Splits a comma-separated list of exact HTTPS origins, keeping entries that are not origins. */
export function parseWebOrigins(value: string) {
  const entries = value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  return {
    origins: new Set(entries.filter((entry) => secureOrigin(entry) === entry)),
    invalid: entries.filter((entry) => secureOrigin(entry) !== entry),
  };
}

/** Whether a request's origin is the server itself rather than another web client. */
export function isOwnOrigin(origin: string, headers: Readonly<Record<string, string | undefined>>) {
  const host = origin.slice(origin.indexOf("://") + 3).toLowerCase();
  return [headers.host, headers["x-forwarded-host"]?.split(",")[0]].some(
    (value) => value?.trim().toLowerCase() === host,
  );
}
