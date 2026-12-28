import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { expect } from "vite-plus/test";

const CORES = ["core", "../antigravity/live/core"];
// Pure helpers and types only; everything else reaches the core as a value.
const ALLOWED_IMPORT = /^(?:\.\/[^/]+|node:util|@t3tools\/contracts\/[^/]+)$/;
const EFFECTFUL =
  /\b(?:async|await|Promise|fetch|WebSocket|setTimeout|setInterval|Date|performance|process|Buffer|console|globalThis|crypto)\b|Math\.random/;

it.effect("keeps the voice cores free of I/O, clocks and provider wiring", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    for (const core of CORES) {
      const directory = path.join(import.meta.dirname, core);
      const files = (yield* fs.readDirectory(directory)).filter(
        (name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
      );
      expect(files.length, core).toBeGreaterThan(0);
      for (const file of files) {
        const source = yield* fs.readFileString(path.join(directory, file));
        for (const [, specifier] of source.matchAll(/from "([^"]+)"/g)) {
          expect(specifier, file).toMatch(ALLOWED_IMPORT);
        }
        const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*|"[^"\n]*"/g, "");
        expect(code, file).not.toMatch(EFFECTFUL);
      }
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);
