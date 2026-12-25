import type { ProviderAdapter } from "@t3tools/provider-core/server/ProviderAdapter";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as AgyLive from "./agyLive.ts";

export const isAgyLiveEnabled = Effect.map(
  HostProcess.Environment,
  (environment) => environment.T3CODE_EXPERIMENTAL_AGY_LIVE === "1",
);

export const withAgyLive = (adapter: ProviderAdapter["Service"]) =>
  Effect.map(isAgyLiveEnabled, (supportsRealtimeVoice) => ({ ...adapter, supportsRealtimeVoice }));

/** Loads the call runtime, and node-pty with it, on the first session that can use it. */
export const loadAgyLive = Effect.fn("agyLive.load")(function* <E>(
  options: Parameters<typeof AgyLive.makeAgyLive<E>>[0],
) {
  const [{ makeAgyLive }, NodePtyAdapter] = yield* Effect.promise(() =>
    Promise.all([import("./agyLive.ts"), import("../terminal/NodePtyAdapter.ts")]),
  );
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const start = makeAgyLive(options);
  return (input: AgyLive.AgyLiveInput) =>
    start(input).pipe(
      Effect.provide(NodePtyAdapter.layer),
      // Not the whole context: it holds the adapter's scope, and the call must end with its own.
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
});
