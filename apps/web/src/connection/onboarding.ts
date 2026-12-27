import { ConnectionOnboarding, ConnectionBlockedError } from "@t3tools/client-runtime/connection";
import {
  createAtomCommandScheduler,
  createRuntimeCommand,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopSshEnvironmentTarget } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";

import { connectionAtomRuntime } from "./runtime";
// fork(gateway-auth): Redeem an Access handoff through normal T3 pairing.
import { pairThroughGateway } from "@t3tools/gateway-auth-electron/renderer/pairing";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { gatewayAccess } from "./gatewayAccess";

const onboardingScheduler = createAtomCommandScheduler();

type WebPairingInput =
  | ConnectionOnboarding.PairingConnectionInput
  | {
      readonly gatewayAttemptId: string;
      readonly expectedEnvironmentId?: EnvironmentId;
    };

export const connectPairing = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:connection:connect-pairing",
  scheduler: onboardingScheduler,
  concurrency: {
    mode: "singleFlight",
    key: (input: WebPairingInput) => JSON.stringify(input),
  },
  execute: Effect.fn("web.connection.connectPairing")(function* (input: WebPairingInput) {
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
  }),
});

export const connectSshEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:connection:connect-ssh",
  scheduler: onboardingScheduler,
  concurrency: {
    mode: "serial",
    key: (input: { readonly target: DesktopSshEnvironmentTarget }) => JSON.stringify(input.target),
  },
  execute: (input: ConnectionOnboarding.SshConnectionInput) =>
    ConnectionOnboarding.ConnectionOnboarding.pipe(
      Effect.flatMap((onboarding) => onboarding.registerSsh(input)),
    ),
});

export const reachesEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:connection:reaches-environment",
  execute: (input: { readonly host: string; readonly environmentId: EnvironmentId }) =>
    ConnectionOnboarding.ConnectionOnboarding.pipe(
      Effect.flatMap((onboarding) => onboarding.reaches(input)),
    ),
});

export const pairRouteDirectly = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:connection:pair-route-directly",
  scheduler: onboardingScheduler,
  concurrency: {
    mode: "singleFlight",
    key: (input: ConnectionOnboarding.DirectPairingInput) => input.routeId,
  },
  execute: (input: ConnectionOnboarding.DirectPairingInput) =>
    ConnectionOnboarding.ConnectionOnboarding.pipe(
      Effect.flatMap((onboarding) => onboarding.pairDirectly(input)),
    ),
});
