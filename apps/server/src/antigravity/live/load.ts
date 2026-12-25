import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as AntigravityLive from "./antigravityLive.ts";

/** Loads the call runtime, and node-pty with it, on the first session that can use it. */
export const loadAntigravityLive = Effect.fn("antigravityLive.load")(function* <E>(
  options: Parameters<typeof AntigravityLive.makeAntigravityLive<E>>[0],
) {
  const [{ makeAntigravityLive }, NodePtyAdapter] = yield* Effect.promise(() =>
    Promise.all([import("./antigravityLive.ts"), import("../../terminal/NodePtyAdapter.ts")]),
  );
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const start = makeAntigravityLive(options);
  return (input: AntigravityLive.AntigravityLiveInput) =>
    start(input).pipe(
      Effect.provide(NodePtyAdapter.layer),
      // Not the whole context: it holds the adapter's scope, and the call must end with its own.
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
});
