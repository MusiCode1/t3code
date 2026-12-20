import { EnvironmentRegistry } from "@t3tools/client-runtime/connection";
import {
  createAtomCommandScheduler,
  createRuntimeCommand,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { connectionAtomRuntime } from "../runtime";
import { forgetEnvironmentGateways, forgetRemovedGatewayCertificates } from "./environment";

const scheduler = createAtomCommandScheduler();
const concurrency = { mode: "serial", key: () => "gateway-route-removal" } as const;

export const removeEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "environment-catalog:remove",
  scheduler,
  concurrency,
  execute: Effect.fn("mobile.gateway.removeEnvironment")(function* (environmentId: EnvironmentId) {
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const before = yield* SubscriptionRef.get(registry.entries);
    yield* registry.remove(environmentId);
    const after = yield* SubscriptionRef.get(registry.entries);
    yield* Effect.tryPromise(() =>
      forgetEnvironmentGateways(before.get(environmentId) ?? null, [...after.values()]),
    );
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
    yield* Effect.tryPromise(() =>
      forgetRemovedGatewayCertificates(before ?? null, [...after.values()]),
    );
  }),
});
