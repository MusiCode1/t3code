import { secureOrigin } from "@t3tools/gateway-auth-core/core";

const STORAGE_KEY = "t3code:gateway-origins:v1";

/**
 * Origins this browser signed in to through a gateway. The gateway's cookie is HttpOnly, so this
 * list only says which requests must carry it.
 */
export function createGatewayOrigins(storage: Pick<Storage, "getItem" | "setItem">) {
  let saved = new Set<string>();
  let pending: string | null = null;

  function load() {
    try {
      const value: unknown = JSON.parse(storage.getItem(STORAGE_KEY) ?? "[]");
      saved = new Set(
        Array.isArray(value)
          ? value.filter(
              (origin): origin is string =>
                typeof origin === "string" && secureOrigin(origin) === origin,
            )
          : [],
      );
    } catch {
      saved = new Set();
    }
  }
  function save(change: (origins: Set<string>) => void) {
    load();
    change(saved);
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify([...saved]));
    } catch {
      // Blocked storage keeps the sign-in for this tab only.
    }
  }
  load();

  return {
    storageKey: STORAGE_KEY,
    reload: load,
    has: (origin: string) => saved.has(origin),
    /** Whether a request must carry the gateway cookie, including one that is still pairing. */
    covers(url: string) {
      if (saved.size === 0 && pending === null) return false;
      const origin = secureOrigin(url);
      return origin !== null && (origin === pending || saved.has(origin));
    },
    setPending(origin: string | null) {
      pending = origin;
    },
    add: (origin: string) => save((origins) => origins.add(origin)),
    remove: (origin: string) => save((origins) => origins.delete(origin)),
  };
}

export type GatewayOrigins = ReturnType<typeof createGatewayOrigins>;
