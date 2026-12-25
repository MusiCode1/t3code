import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import { expect } from "vite-plus/test";
import { isAgyLiveEnabled, loadAgyLive } from "./capability.ts";

// Behaves like agy 1.6.4: refuses voice while loading, then opens a silent microphone connection
// and a speaker connection that repeats what it heard.
const FAKE_AGY = `#!${process.execPath}
const net = require("node:net"), fs = require("node:fs"), path = require("node:path");
const [host, port] = process.env.ANTIGRAVITY_MIC.split(":");
const data = path.join(process.env.HOME, ".gemini", "antigravity-cli");
fs.writeFileSync(path.join(data, "launch.json"), JSON.stringify({ pid: process.pid, args: process.argv.slice(2) }));
process.stdin.setRawMode(true);
let typed = "", attempts = 0;
process.stdin.on("data", (key) => {
  if (String(key) !== "\\r") { typed += key; process.stdout.write("\\x1b[1m" + key + "\\x1b[0m"); return; }
  if (typed !== "/voice live") process.exit(3);
  typed = "";
  if (++attempts === 1) return void process.stdout.write("Live mode isn't available in this session.");
  const speaker = net.connect(port, host), microphone = net.connect(port, host);
  speaker.write("JETSKI-AUDIO/1 speaker rate=24000\\n");
  microphone.on("data", (pcm) => {
    if (!pcm.some((byte) => byte !== 0)) return;
    const header = Buffer.from("A\\0\\0\\0\\0", "latin1");
    header.writeUInt32LE(pcm.length, 1);
    speaker.write(Buffer.concat([header, pcm, Buffer.from("C\\0\\0\\0\\0", "latin1")]));
    if (pcm.includes(99)) process.exit(0);
  });
});
process.stdout.write("? for shortcuts");
`;

const setup = Effect.fn("test.agyLive.setup")(function* (onboarded = true) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-live-" });
  const profileDirectory = path.join(root, "profile");
  const data = path.join(profileDirectory, "antigravity-acp");
  const userHome = path.join(root, "home");
  yield* fs.makeDirectory(path.join(data, "cache"), { recursive: true });
  yield* fs.makeDirectory(path.join(userHome, ".gemini"), { recursive: true });
  yield* fs.writeFileString(path.join(userHome, ".gitconfig"), "[user]");
  yield* fs.writeFileString(path.join(profileDirectory, "GEMINI.md"), "rules");
  if (onboarded) {
    yield* fs.writeFileString(
      path.join(data, "cache", "onboarding.json"),
      '{"onboardingComplete":true}',
    );
  }
  const command = path.join(root, "agy");
  yield* fs.writeFileString(command, FAKE_AGY);
  yield* fs.chmod(command, 0o755);
  const start = yield* loadAgyLive({
    profileDirectory,
    userHome,
    prepareSpawn: () => Effect.succeed({ command, env: {} }),
    withProcess: (_stop, task) => task,
  });
  return {
    fs,
    path,
    profileDirectory,
    launch: fs
      .readFileString(path.join(data, "launch.json"))
      .pipe(Effect.map((text) => JSON.parse(text) as { pid: number; args: string[] })),
    launched: fs.exists(path.join(data, "launch.json")),
    start: (runtimeMode: "auto" | "approval-required" = "auto") =>
      start({
        sessionId: "session-1",
        cwd: root,
        runtimePolicy: ProviderAdapterRuntimePolicy.make({
          runtimeMode,
          interactionMode: "default",
          cwd: root,
        }),
      }),
  };
});

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

it.live("carries audio both ways and leaves no process behind", () =>
  Effect.gen(function* () {
    const test = yield* setup();
    const scope = yield* Scope.make();
    const call = yield* test.start().pipe(Scope.provide(scope));
    const { pid, args } = yield* test.launch;
    expect(args).toEqual(expect.arrayContaining(["--conversation", "session-1", "auto"]));

    const heard = yield* Deferred.make<void>();
    const cleared = yield* Deferred.make<void>();
    call.audio!.listen((event) => {
      if (event === "clear") Deferred.doneUnsafe(cleared, Effect.void);
      else if (event.includes(7)) Deferred.doneUnsafe(heard, Effect.void);
    });
    call.audio!.capture(new Uint8Array(2560).fill(7));
    yield* Deferred.await(heard);
    yield* Deferred.await(cleared);

    expect(isRunning(pid)).toBe(true);
    yield* Scope.close(scope, Exit.void);
    expect(isRunning(pid)).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("ends the call when agy hangs up", () =>
  Effect.gen(function* () {
    const test = yield* setup();
    const call = yield* test.start();
    call.audio!.capture(new Uint8Array(2560).fill(99));
    expect(yield* call.awaitTerminal).toBe("closed");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("shares the profile and the user's files with the terminal", () =>
  Effect.gen(function* () {
    const test = yield* setup();
    yield* test.start();
    const home = test.path.join(test.profileDirectory, "t3-live-home");
    expect(yield* test.fs.readFileString(test.path.join(home, ".gitconfig"))).toBe("[user]");
    expect(yield* test.fs.readFileString(test.path.join(home, ".gemini", "GEMINI.md"))).toBe(
      "rules",
    );
    // A second call reuses the same home.
    yield* test.start();
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("does not launch agy when it cannot keep the thread's permissions or consent", () =>
  Effect.gen(function* () {
    const supervised = yield* setup();
    expect(yield* supervised.start("approval-required").pipe(Effect.flip)).toMatchObject({
      reason: "runtime-policy",
    });
    expect(yield* supervised.launched).toBe(false);
    const fresh = yield* setup(false);
    expect(yield* fresh.start().pipe(Effect.flip)).toMatchObject({ reason: "unavailable" });
    expect(yield* fresh.launched).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("stays off unless the server opts in", () =>
  Effect.gen(function* () {
    for (const [flag, enabled] of [
      [undefined, false],
      ["0", false],
      ["1", true],
    ] as const) {
      expect(
        yield* isAgyLiveEnabled.pipe(
          Effect.provideService(
            HostProcess.Environment,
            flag === undefined ? {} : { T3CODE_EXPERIMENTAL_AGY_LIVE: flag },
          ),
        ),
      ).toBe(enabled);
    }
  }),
);
