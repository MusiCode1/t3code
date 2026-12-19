#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { vitePlusCommand } from "./check-changed-command.ts";

class SyncError extends Schema.TaggedError<SyncError>()("SyncError", {
  message: Schema.String,
}) {}

const git = (...args: string[]) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const child = yield* spawner.spawn(ChildProcess.make("git", args, { stderr: "inherit" }));
      const [output, code] = yield* Effect.all(
        [
          child.stdout.pipe(
            Stream.decodeText(),
            Stream.runFold(
              () => "",
              (text, chunk) => text + chunk,
            ),
          ),
          child.exitCode.pipe(Effect.map(Number)),
        ],
        { concurrency: "unbounded" },
      );
      if (code !== 0 && !(args[0] === "merge-tree" && code === 1)) {
        return yield* new SyncError({ message: `git ${args.join(" ")} exited with ${code}` });
      }
      return output;
    }),
  );

const resolve = Effect.fn("forkSync.resolve")(function* (ref: string) {
  return (yield* git("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`)).trim();
});

const paths = (output: string) => output.split("\0").filter(Boolean);

const conflicts = Effect.fn("forkSync.conflicts")(function* (left: string, right: string) {
  const output = yield* git(
    "merge-tree",
    "--write-tree",
    "--name-only",
    "--no-messages",
    "-z",
    left,
    right,
  );
  return paths(output).slice(1);
});

export function classify(path: string, local: Set<string>, repeated: Set<string>) {
  if (
    /\/i18n\/translations\/[^/]+\.json$/.test(path) ||
    /(?:^|\/)(?:pnpm-lock\.yaml|agentContextBudget\.json|legacy-mock-soup-allowlist\.json|[^/]+\.generated\.tsx?)$/.test(
      path,
    )
  ) {
    return "generated/catalog";
  }
  if (repeated.has(path)) return "double merge";
  return local.has(path) ? "fork" : "RTL";
}

export function migrationCollisions(files: string[]) {
  const names = new Map<number, Set<string>>();
  for (const path of files) {
    const match = /\/Migrations\/(\d+)_([^/.]+)\.ts$/.exec(path);
    if (!match) continue;
    const id = Number(match[1]);
    const entries = names.get(id) ?? new Set<string>();
    entries.add(path);
    names.set(id, entries);
  }
  return [...names.values()].filter((entries) => entries.size > 1).map((entries) => [...entries]);
}

export function largeFiles(numstat: string) {
  return paths(numstat).filter((row) => {
    const [added, deleted, path] = row.split("\t");
    return (
      path &&
      /\.tsx?$/.test(path) &&
      !path.includes(".test.") &&
      Number(added) + Number(deleted) > 200
    );
  });
}

const flags = {
  head: Flag.String("head").pipe(Flag.withDefault("HEAD")),
  official: Flag.String("official").pipe(Flag.withDefault("3cdce8764b")),
  rtl: Flag.String("rtl").pipe(Flag.withDefault("ttv20/patched")),
  officialBase: Flag.String("official-base").pipe(Flag.withDefault("68d4f98606")),
  rtlBase: Flag.String("rtl-base").pipe(Flag.withDefault("f06ec9f6f8")),
  forkBase: Flag.String("fork-base").pipe(Flag.withDefault("e786d17ae4")),
  syncBase: Flag.String("sync-base").pipe(Flag.withDefault("619f10cc55")),
  history: Flag.String("history").pipe(
    Flag.withSchema(Schema.String.check(Schema.isPattern(/^\d+$/))),
    Flag.withDefault("3"),
  ),
  checkFrom: Flag.String("check-from").pipe(Flag.withDefault("")),
};

interface SyncOptions {
  head: string;
  official: string;
  rtl: string;
  officialBase: string;
  rtlBase: string;
  forkBase: string;
  syncBase: string;
  history: string;
  checkFrom: string;
}

export const reportSync = Effect.fn("forkSync.report")(function* (options: SyncOptions) {
  const head = yield* resolve(options.head);
  const officialBase = yield* resolve(options.officialBase);
  const rtlBase = yield* resolve(options.rtlBase);
  const forkBase = yield* resolve(options.forkBase);
  const syncBase = yield* resolve(options.syncBase);
  yield* Console.log({ head, officialBase, rtlBase, forkBase, syncBase });
  const local = new Set(paths(yield* git("diff", "--name-only", "-z", rtlBase, forkBase)));
  for (const path of paths(yield* git("diff", "--name-only", "-z", syncBase, head)))
    local.add(path);
  const repeated = new Set(yield* conflicts(rtlBase, officialBase));
  const stats = yield* git("diff", "--diff-filter=M", "--numstat", "-z", officialBase, head);
  const large = largeFiles(stats);
  yield* Console.log(`Modified TS/TSX files over 200 lines: ${large.length}`, large);

  const history = new Map<string, string[]>();
  const merges = yield* git(
    "log",
    "--first-parent",
    "--merges",
    "--max-parents=2",
    `--max-count=${options.history}`,
    "--format=%H %P",
    head,
  );
  for (const line of merges.split("\n").filter(Boolean)) {
    const [merge, left, right] = line.split(" ");
    if (!merge || !left || !right) return yield* new SyncError({ message: line });
    for (const path of yield* conflicts(left, right)) {
      history.set(path, [...(history.get(path) ?? []), merge.slice(0, 10)]);
    }
  }

  const migrations = Effect.fn("forkSync.migrations")(function* (ref: string) {
    return paths(
      yield* git(
        "ls-tree",
        "-r",
        "--name-only",
        "-z",
        ref,
        "apps/server/src/persistence/Migrations",
      ),
    );
  });
  const ours = yield* migrations(head);
  for (const [label, ref] of [
    ["official", options.official],
    ["RTL", options.rtl],
  ] as const) {
    const target = yield* resolve(ref);
    const gap = yield* git("rev-list", "--left-right", "--count", `${head}...${target}`);
    const files = yield* conflicts(head, target);
    yield* Console.log(
      `${label} ${target} | ahead/behind: ${gap.trim()} | conflicts: ${files.length}`,
    );
    const double = label === "RTL" ? repeated : new Set<string>();
    const groups = Map.groupBy(files, (path) => classify(path, local, double));
    for (const [kind, group] of groups) {
      yield* Console.log(`${kind}: ${group.length}`);
      for (const path of group) {
        yield* Console.log(path, history.get(path) ?? []);
      }
    }
    const collisions = migrationCollisions([...ours, ...(yield* migrations(target))]);
    yield* Console.log(`Migration ID collisions: ${collisions.length}`, collisions);
  }

  if (options.checkFrom) {
    if (head !== (yield* resolve("HEAD"))) {
      return yield* new SyncError({ message: "--check-from requires the checked-out HEAD" });
    }
    const base = yield* resolve(options.checkFrom);
    const [command, args] = vitePlusCommand(["run", "check:changed", base]);
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const code = yield* spawner.exitCode(
      ChildProcess.make(command, args, {
        stdout: "inherit",
        stderr: "inherit",
      }),
    );
    if (Number(code) !== 0) return yield* new SyncError({ message: `Checks exited with ${code}` });
  }
});

if (import.meta.main) {
  Command.run(Command.make("fork-sync", flags, reportSync), { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
