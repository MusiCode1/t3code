import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { describe, expect } from "vite-plus/test";
import { checkCatalogSync, checkOwnership, inventory } from "./forkRegistry.ts";
import { coreImportAllowed, inspectSource } from "./forkSource.ts";

const entry = {
  id: "feature",
  status: "stable",
  title: "Feature",
  summary: "Example",
  branch: "fork/main",
  paths: ["app/feature"],
  markerTags: [],
  packages: [],
  migrations: [],
  patches: [],
  workflows: [],
  upstreamHooks: ["app/index.ts"],
  crossModuleHooks: [],
  pureCorePaths: [],
} as const;

describe("fork ownership", () => {
  const changes = inventory(
    ["A", "app/feature/core.ts", "M", "app/index.ts", "M", "docs/index.md"],
    new Set(["app/feature/core.test.ts"]),
  );
  const files = new Set([...changes.added, ...changes.modified]);
  it("counts untracked tests and requires one owner even without markers", () => {
    expect(checkOwnership([entry], files, changes).failures).toEqual([]);
    const failures = checkOwnership(
      [{ ...entry, paths: ["app/feature/core.ts"], upstreamHooks: [] }],
      files,
      changes,
    ).failures;
    expect(failures).toContain("app/feature/core.test.ts: no fork owner");
    expect(failures).toContain("app/index.ts: unregistered upstream change");
    expect(
      checkOwnership([entry, { ...entry, id: "duplicate" }], files, changes).failures.join(),
    ).toContain("multiple owners");
  });
  it("rejects broad ownership, experimental leakage and misclassified hooks", () => {
    const { failures } = checkOwnership(
      [
        {
          ...entry,
          paths: ["app"],
          crossModuleHooks: ["app/index.ts"],
          upstreamHooks: ["app/feature/core.ts"],
        },
        { ...entry, id: "sandbox", status: "experimental", branch: "feature/sandbox" },
      ],
      files,
      changes,
    );
    expect(failures.join()).toContain("ownership includes upstream file");
    expect(failures.join()).toContain("experimental path present");
    expect(failures.join()).toContain("invalid cross-module hook");
    expect(failures.join()).toContain("stale upstream hook");
  });
  it("requires catalog docs to match stable and experimental registry entries", () => {
    const entries = [
      entry,
      { ...entry, id: "sandbox", status: "experimental" as const, branch: "feature/sandbox" },
    ];
    const options = {
      label: ".github/README.md",
      splitHeading: "## מודולים ניסיוניים",
      linkPattern: /\[`([a-z0-9-]+)`\]\(\.\.\/fork\/registry\/\1\.json\)/g,
    };
    const valid = [
      "- **פיצ'ר** ([`feature`](../fork/registry/feature.json))",
      "## מודולים ניסיוניים",
      "- **ניסוי** ([`sandbox`](../fork/registry/sandbox.json))",
    ].join("\n");
    expect(checkCatalogSync(entries, valid, options)).toEqual([]);
    expect(
      checkCatalogSync(
        entries,
        "## מודולים ניסיוניים\n[`sandbox`](../fork/registry/sandbox.json)",
        options,
      ),
    ).toEqual([".github/README.md stable module list does not match the registry"]);
  });
});

describe("fork AST boundaries", () => {
  it.effect("rejects non-core imports, re-exports, clocks and ambient I/O", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const file = "app/core/file.ts";
      const errors: string[] = [];
      const inspect = (code: string) =>
        inspectSource(
          file,
          code,
          true,
          (spec) => {
            if (!coreImportAllowed(spec, file, "app/core", [], path)) errors.push(spec);
          },
          (message) => errors.push(message),
        );
      inspect(
        'import { join } from "./bytes.ts"; type T = Promise<string>; const o = {document: "fetch()"}; o.document; // Math.random()',
      );
      inspect(
        "interface T extends Promise<string> {} class X extends Base<Date> implements Promise<Date> {}",
      );
      inspect("const choose = identity<Date>; type T = typeof identity<Promise<string>>;");
      expect(errors).toEqual([]);
      for (const code of [
        'import "../io";',
        'export * from "../io.ts";',
        'import("node:fs")',
        'require("../io")',
        "import(target)",
        "Date.now()",
        "class X extends (Date.now() ? A : B) {}",
        "const X = class extends mixin(Math.random()) {}",
        "const a = choose(Date.now())<string>;",
        "const b = choose(Math.random())<number>;",
        'Math["random"]()',
        "const {random} = Math",
        "fetch(url)",
        "globalThis.process.env",
        "async () => 1",
        "new Promise(f)",
        'import "node:util"',
      ]) {
        errors.length = 0;
        inspect(code);
        expect(errors.length, code).toBeGreaterThan(0);
      }
    }).pipe(Effect.provide(Path.layer)),
  );
  it("visits aliases even when the file contains no package name", () => {
    const imports: string[] = [];
    inspectSource(
      "adapter.ts",
      'export { x } from "~/adapter"; type T = import("./types").T; import("./" + "driver");',
      false,
      (spec) => imports.push(spec),
      () => {},
    );
    expect(imports).toEqual(["~/adapter", "./types", "./driver"]);
  });
});
