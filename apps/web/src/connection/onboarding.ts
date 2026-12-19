import { ConnectionBlockedError, ConnectionOnboarding } from "@t3tools/client-runtime/connection";
import {
  createAtomCommandScheduler,
  createRuntimeCommand,
} from "@t3tools/client-runtime/state/runtime";
import type { DesktopSshEnvironmentTarget, EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { FetchHttpClient } from "effect/http";

import { connectionAtomRuntime } from "./runtime";

const onboardingScheduler = createAtomCommandScheduler();

type WebPairingInput = ConnectionOnboarding.PairingConnectionInput & {
  readonly gatewayAttemptId?: string;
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
    if (input.gatewayAttemptId === undefined) return yield* onboarding.registerPairing(input);
    const id = input.gatewayAttemptId;
    const access = window.desktopBridge?.gatewayAccess;
    if (access === undefined) return yield* Effect.interrupt;
    const gatewayFailure = () =>
      new ConnectionBlockedError({
        reason: "authentication",
        detail: "Cloudflare Access operation failed",
      });
    return yield* Effect.gen(function* () {
      const handoff = yield* Effect.tryPromise({
        try: () => access.open(id),
        catch: gatewayFailure,
      });
      if (handoff === null) return yield* Effect.interrupt;
      const environmentId = yield* onboarding
        .registerPairing({
          host: handoff.origin,
          pairingCode: handoff.pairingCredential,
          ...(input.expectedEnvironmentId === undefined
            ? {}
            : { expectedEnvironmentId: input.expectedEnvironmentId }),
        })
        .pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }));
      const committed = yield* Effect.tryPromise({
        try: () => access.finish(id, true),
        catch: gatewayFailure,
      });
      return committed ? environmentId : yield* Effect.interrupt;
    }).pipe(
      Effect.ensuring(
        Effect.ignore(
          Effect.tryPromise({
            try: () => access.finish(id, false),
            catch: gatewayFailure,
          }),
        ),
      ),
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
