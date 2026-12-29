import * as Effect from "effect/Effect";
import type {
  PinnedRuntimeInstallInput,
  PinnedRuntimeInstallError,
  PinnedRuntimePaths,
} from "./pinnedRuntime.ts";

import { parseServiceState, SERVICE_STATE_FILE } from "./serviceProtocol.ts";

declare const __T3_BUN_AOT__: boolean;

const hasBunAot = ({ fs, path }: PinnedRuntimeInstallInput, directory: string) =>
  fs.exists(path.join(directory, "server.aot"));

// A separate native CLI can update a home whose running service uses AOT.
const usesBunAot = Effect.fn("bunAot.usesBunAot")(function* (home: PinnedRuntimeInstallInput) {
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

export const selectDistribution = Effect.fn("bunAot.selectDistribution")(function* (
  input: PinnedRuntimeInstallInput,
  InstallError: typeof PinnedRuntimeInstallError,
): Effect.fn.Return<PinnedRuntimeInstallInput, PinnedRuntimeInstallError> {
  const bunAot = yield* usesBunAot(input).pipe(
    Effect.mapError((cause) => new InstallError({ step: "reading the service runtime", cause })),
  );
  if (bunAot && (input.platform !== "linux" || input.arch !== "x64")) {
    return yield* new InstallError({ step: "selecting a Linux x64 Bun AOT runtime" });
  }
  return {
    ...input,
    ...(bunAot ? { archiveName: `t3-${input.version}-linux-x64-bun-aot.tar.gz` } : {}),
    validate: Effect.fn("bunAot.validate")(function* (paths: PinnedRuntimePaths) {
      const actual = yield* hasBunAot(input, paths.versionDir).pipe(
        Effect.mapError((cause) => new InstallError({ step: "reading the runtime type", cause })),
      );
      if (actual !== bunAot) {
        return yield* new InstallError({
          step: "matching the installed runtime type (Bun AOT or native)",
        });
      }
      yield* input.validate(paths);
    }),
  };
});
