// fork(gateway-auth): Persist the gateway's encrypted credentials in this desktop profile.
import { initializeAccessCredentials } from "@t3tools/gateway-auth-electron/access";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

export const makeGatewayAccessStorage = Effect.fn("desktop.gatewayAccess.makeStorage")(function* (
  stateDir: string,
  platform: NodeJS.Platform,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const clock = yield* Clock.Clock;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const runPromise = Effect.runPromiseWith(context);
  const filePath = path.join(stateDir, "gateway-access.bin");
  return Effect.promise(() =>
    initializeAccessCredentials(
      {
        read: () =>
          runPromise(
            fs.readFileString(filePath).pipe(
              Effect.catchIf(
                (error) => error.reason._tag === "NotFound",
                () => Effect.succeed(null),
              ),
            ),
          ),
        write: (contents) => runPromise(writeFileStringAtomically({ filePath, contents })),
      },
      platform,
      () => clock.currentTimeMillisUnsafe(),
    ),
  );
});
