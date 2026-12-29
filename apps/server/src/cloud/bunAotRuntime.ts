import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";

import { parseServiceState, SERVICE_STATE_FILE } from "./serviceProtocol.ts";

declare const __T3_BUN_AOT__: boolean;

interface RuntimeHome {
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly baseDir: string;
}

export const hasBunAot = ({ fs, path }: RuntimeHome, directory: string) =>
  fs.exists(path.join(directory, "server.aot"));

// A separate native CLI can update a home whose running service uses AOT.
export const usesBunAot = Effect.fn("bunAot.usesBunAot")(function* (home: RuntimeHome) {
  if (typeof __T3_BUN_AOT__ !== "undefined" && __T3_BUN_AOT__) return true;
  const { fs, path, baseDir } = home;
  const runtime = path.join(baseDir, "runtime");
  const text = yield* fs.readFileString(path.join(runtime, SERVICE_STATE_FILE)).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.undefined,
    ),
  );
  if (text === undefined) return false;
  const state = parseServiceState(text);
  if (!state) return false;
  return yield* hasBunAot(home, path.join(runtime, "versions", state.activeVersion));
});
