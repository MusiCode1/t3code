import { EnvironmentRegistry } from "@t3tools/client-runtime/connection";
import {
  createAtomCommandScheduler,
  createRuntimeCommand,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { connectionAtomRuntime } from "../runtime";
import { forgetEnvironmentGateways, forgetRemovedGatewayCertificates } from "./environment";

const scheduler = createAtomCommandScheduler();
const concurrency = { mode: "serial", key: () => "gateway-route-removal" } as const;

class GatewayCredentialCleanupError extends Schema.TaggedError<GatewayCredentialCleanupError>()(
  "GatewayCredentialCleanupError",
  { cause: Schema.Defect() },
) {}

export const removeEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "environment-catalog:remove",
  scheduler,
  concurrency,
  execute: Effect.fn("mobile.gateway.removeEnvironment")(function* (environmentId: EnvironmentId) {
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const before = yield* SubscriptionRef.get(registry.entries);
    yield* registry.remove(environmentId);
    const after = yield* SubscriptionRef.get(registry.entries);
    yield* Effect.tryPromise({
      try: () => forgetEnvironmentGateways(before.get(environmentId) ?? null, [...after.values()]),
      catch: (cause) => new GatewayCredentialCleanupError({ cause }),
    });
  }),
});

export const removeRoute = createRuntimeCommand(connectionAtomRuntime, {
  label: "environment-catalog:remove-route",
  scheduler,
  concurrency,
  execute: Effect.fn("mobile.gateway.removeRoute")(function* (input: {
    readonly environmentId: EnvironmentId;
    readonly routeId: string;
  }) {
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const before = (yield* SubscriptionRef.get(registry.entries)).get(input.environmentId);
    yield* registry.removeRoute(input.environmentId, input.routeId);
    const after = yield* SubscriptionRef.get(registry.entries);
    yield* Effect.tryPromise({
      try: () =>
        forgetRemovedGatewayCertificates(before === undefined ? [] : [before], after.values()),
      catch: (cause) => new GatewayCredentialCleanupError({ cause }),
    });
  }),
});

export const removeRelayEnvironmentsAndForgetCertificates = Effect.fn(
  "mobile.gateway.removeRelayEnvironmentsAndForgetCertificates",
)(function* () {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const before = yield* SubscriptionRef.get(registry.entries);
  const removal = yield* Effect.exit(registry.removeRelayEnvironments());
  const after = yield* SubscriptionRef.get(registry.entries);
  const cleanup = yield* Effect.exit(
    Effect.tryPromise({
      try: () => forgetRemovedGatewayCertificates(before.values(), after.values()),
      catch: (cause) => new GatewayCredentialCleanupError({ cause }),
    }),
  );
  yield* removal;
  yield* cleanup;
});
