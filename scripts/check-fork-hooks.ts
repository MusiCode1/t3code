#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import { Command } from "effect/cli";

import { gitLines } from "./check-changed.ts";
import registry from "./fork-hooks.json" with { type: "json" };

export function checkForkHooks(
  lines: readonly string[],
  features: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>,
) {
  const missing = new Set<string>();
  const errors: string[] = [];
  for (const [feature, files] of Object.entries(features)) {
    for (const [file, names] of Object.entries(files)) {
      for (const name of names) {
        const key = `${file}: fork(${feature}) ${name}`;
        if (missing.has(key)) errors.push(`Duplicate registration: ${key}`);
        missing.add(key);
      }
    }
  }

  for (const line of lines) {
    const match = /^(.+?):\d+:.*?(?:\/\/|\/\*)\s*fork\(([a-z0-9-]+)\)\s+([a-z0-9-]+)(?=\s|$)/.exec(
      line,
    );
    if (!match || !missing.delete(`${match[1]}: fork(${match[2]}) ${match[3]}`)) {
      errors.push(`Unregistered, repeated or malformed hook: ${line}`);
    }
  }
  return [...errors, ...Array.from(missing, (key) => `Missing hook: ${key}`)];
}

const command = Command.make("check-fork-hooks", {}, () =>
  Effect.gen(function* () {
    const lines = yield* gitLines(".", [
      "grep",
      "--untracked",
      "-n",
      "-I",
      "-E",
      "(//|/[*])[[:space:]]*fork[(]",
      "--",
      "apps",
      "packages",
      "scripts",
    ]);
    const errors = checkForkHooks(lines, registry);
    if (errors.length > 0) return yield* Effect.fail(errors.join("\n"));
    yield* Console.log(`Verified ${lines.length} fork hooks.`);
  }),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
