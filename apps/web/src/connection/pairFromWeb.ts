// fork(gateway-auth): Redeem an Access handoff through normal T3 pairing.
import { ConnectionBlockedError, ConnectionOnboarding } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { pairThroughGateway } from "@t3tools/gateway-auth-electron/renderer/pairing";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { gatewayAccess } from "./gatewayAccess";

type WebPairingInput =
  | ConnectionOnboarding.PairingConnectionInput
  | {
      readonly gatewayAttemptId: string;
      readonly expectedEnvironmentId?: EnvironmentId;
    };

export const pairFromWeb = Effect.fn("web.connection.connectPairing")(function* (
  input: WebPairingInput,
) {
  const onboarding = yield* ConnectionOnboarding.ConnectionOnboarding;
  if (!("gatewayAttemptId" in input)) return yield* onboarding.registerPairing(input);
  const id = input.gatewayAttemptId;
  const access = gatewayAccess();
  if (access === undefined) return yield* Effect.interrupt;
  return yield* pairThroughGateway(
    access,
    id,
    (host, pairingCode) =>
      onboarding
        .registerPairing({
          host,
          pairingCode,
          ...(input.expectedEnvironmentId === undefined
            ? {}
            : { expectedEnvironmentId: input.expectedEnvironmentId }),
        })
        .pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" })),
    (failure) => new ConnectionBlockedError(failure),
  );
});
