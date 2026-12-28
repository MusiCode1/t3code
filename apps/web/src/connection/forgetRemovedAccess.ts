import { ConnectionTransientError } from "@t3tools/client-runtime/connection";
import type { ConnectionCatalogDocument } from "@t3tools/client-runtime/platform";
import * as Effect from "effect/Effect";

import { gatewayAccess } from "./gatewayAccess";

// fork(gateway-auth): Forget origins whose last saved bearer profile was removed.
export const forgetRemovedAccess = (
  previous: ConnectionCatalogDocument,
  next: ConnectionCatalogDocument,
) => {
  const access = gatewayAccess();
  if (access === undefined || previous.profiles === next.profiles) return Effect.void;
  const origins = (catalog: ConnectionCatalogDocument) =>
    new Set(
      catalog.profiles.flatMap((profile) => {
        if (profile._tag !== "BearerConnectionProfile") return [];
        const url = URL.parse(profile.httpBaseUrl);
        return url?.protocol === "https:" ? [url.origin] : [];
      }),
    );
  const remaining = origins(next);
  return Effect.forEach(
    [...origins(previous)].filter((origin) => !remaining.has(origin)),
    (origin) =>
      Effect.tryPromise({
        try: () => access.forget(origin),
        catch: () =>
          new ConnectionTransientError({
            reason: "remote-unavailable",
            detail: "Could not forget a gateway session.",
          }),
      }).pipe(Effect.catch((failure) => Effect.logWarning(failure.detail))),
    { discard: true },
  );
};
