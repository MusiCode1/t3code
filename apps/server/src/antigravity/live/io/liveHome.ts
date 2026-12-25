import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

const LIVE_HOME = "t3-live-home";

/**
 * agy's terminal takes its data folder only from HOME, unlike `agy acp`. This home points at the
 * provider profile and links everything else in the user's home, so commands the agent runs still
 * find their configuration. The profile folder is linked rather than its files because agy
 * replaces its sign-in file, which would leave a second copy.
 */
export const prepareLiveHome = Effect.fn("antigravityLive.prepareLiveHome")(function* (input: {
  readonly profileDirectory: string;
  readonly userHome: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = path.join(input.profileDirectory, LIVE_HOME);
  const gemini = path.join(home, ".gemini");
  yield* fs.makeDirectory(gemini, { recursive: true, mode: 0o700 });

  const link = Effect.fnUntraced(function* (target: string, name: string) {
    const current = yield* fs.readLink(name).pipe(Effect.orElseSucceed(() => undefined));
    if (current === target) return;
    if (current !== undefined) yield* fs.remove(name);
    else if (yield* fs.exists(name)) return;
    yield* fs.symlink(target, name);
  });

  yield* link(
    path.join(input.profileDirectory, "antigravity-acp"),
    path.join(gemini, "antigravity-cli"),
  );
  for (const entry of yield* fs.readDirectory(input.profileDirectory)) {
    if (entry === LIVE_HOME || entry.startsWith("antigravity-")) continue;
    yield* link(path.join(input.profileDirectory, entry), path.join(gemini, entry));
  }
  for (const entry of yield* fs.readDirectory(input.userHome)) {
    if (entry === ".gemini") continue;
    yield* link(path.join(input.userHome, entry), path.join(home, entry)).pipe(Effect.ignore);
  }
  return home;
});
