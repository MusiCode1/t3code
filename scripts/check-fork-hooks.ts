#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import ts from "typescript-legacy";
import { Command } from "effect/cli";

import { gitLines } from "./check-changed.ts";
import forkModules from "./fork-modules.json" with { type: "json" };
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

const checkModuleImports = Effect.fn("checkForkHooks.moduleImports")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const modules = new Set(forkModules);
  const names = forkModules.map((file) => path.basename(file)).join("|");
  const files = yield* gitLines(".", [
    "grep",
    "--untracked",
    "-l",
    "-I",
    "-E",
    `/(${names})([.]tsx?)?["']`,
    "--",
    "apps/**/*.ts",
    "apps/**/*.tsx",
    "packages/**/*.ts",
    "packages/**/*.tsx",
  ]);
  const errors: string[] = [];
  for (const file of files) {
    if (modules.has(file.replace(/\.tsx?$/, ""))) continue;
    const source = yield* fs.readFileString(file);
    const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
    for (const node of parsed.statements) {
      if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue;
      const specifier = node.moduleSpecifier;
      if (!specifier || !ts.isStringLiteral(specifier) || !specifier.text.startsWith(".")) continue;
      const target = path
        .join(path.dirname(file), specifier.text)
        .replaceAll("\\", "/")
        .replace(/\.tsx?$/, "");
      if (!modules.has(target)) continue;
      const start = node.getStart(parsed);
      if (
        !/\/\/\s*fork\([a-z0-9-]+\)\s+[a-z0-9-]+\s*$/.test(source.slice(node.getFullStart(), start))
      ) {
        errors.push(
          `${file}:${parsed.getLineAndCharacterOfPosition(start).line + 1}: missing fork marker for ${target}`,
        );
      }
    }
  }
  return errors;
});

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
    const errors = [...checkForkHooks(lines, registry), ...(yield* checkModuleImports())];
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
