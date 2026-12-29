#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import ts from "typescript-legacy";
import { adapt, bunDefines, targets } from "../.github/actions/bun-aot/bun-t3.mjs";

const decodeAssets = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);

export function checkDefines(vite: Record<string, unknown>, bun: Record<string, string>) {
  const { __T3_BUN_AOT__, ...shared } = bun;
  if (__T3_BUN_AOT__ !== "true") throw new Error("Missing Bun AOT flag");
  for (const key of new Set([...Object.keys(vite), ...Object.keys(shared)])) {
    if (!Object.hasOwn(shared, key) || shared[key] !== vite[key]) {
      throw new Error(`Bun and Vite disagree on ${key}`);
    }
  }
}

export function checkRawAssets(file: string, source: string, assets: Record<string, string>) {
  if (!source.includes("rawAsset")) return 0;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const names = new Set(["rawAsset"]);
  for (const statement of tree.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const binding of bindings.elements) {
      if (binding.propertyName?.text === "rawAsset") names.add(binding.name.text);
    }
  }
  let count = 0;
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ((ts.isIdentifier(node.expression) && names.has(node.expression.text)) ||
        (ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === "rawAsset"))
    ) {
      const [asset] = node.arguments;
      if (!asset || !ts.isStringLiteralLike(asset))
        throw new Error(`${file}: expected a literal rawAsset path`);
      if (!Object.hasOwn(assets, asset.text))
        throw new Error(`${file}: missing bundled asset ${asset.text}`);
      count++;
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return count;
}

export const checkBunAot = Effect.fn("checkBunAot")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dirname, "..");
  if (targets.length !== 5) throw new Error("Review the five Bun source adaptations");
  for (const target of targets) {
    const source = yield* fs.readFileString(path.join(root, target));
    const adapted = adapt(target, source);
    if (adapted === source || adapt(target, adapted) !== adapted) {
      throw new Error(`Expected one stable Bun adaptation of ${target}`);
    }
  }
  const { default: vite } = yield* Effect.promise(() => import("../apps/server/vite.config.ts"));
  const defines = bunDefines();
  checkDefines(vite.pack.define, defines);
  const assets = yield* decodeAssets(defines.__T3CODE_SERVER_ASSETS__);
  const src = path.join(root, "apps/server/src");
  const files = yield* fs.glob("**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}", { root: src });
  const counts = yield* Effect.forEach(
    files,
    (file) =>
      fs
        .readFileString(path.join(src, file))
        .pipe(Effect.map((source) => checkRawAssets(file, source, assets))),
    { concurrency: 16 },
  );
  const calls = counts.reduce((total, count) => total + count, 0);
  if (!calls) throw new Error("Found no rawAsset calls in server sources");
  yield* Effect.log(
    `Bun AOT: ${targets.length} adaptations, ${Object.keys(defines).length - 1} shared defines, ${calls} rawAsset calls`,
  );
});

if (import.meta.main) {
  Command.run(
    Command.make("check-bun-aot", {}, () => checkBunAot()),
    { version: "0.0.0" },
  ).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
