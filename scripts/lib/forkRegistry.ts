import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { git } from "../check-changed.ts";
import { coreImportAllowed, inspectSource, sourceResolver } from "./forkSource.ts";

const text = Schema.NonEmptyString.check(Schema.isTrimmed());
const list = Schema.Array(text);
const reasons = Schema.Record(text, text);
const manifest = Schema.Struct({
  id: text,
  title: text,
  status: Schema.Literals(["stable", "experimental"]),
  branch: text,
  summary: text,
  markerTags: list,
  packages: list,
  paths: list,
  pureCorePaths: list,
  upstreamHooks: list,
  crossModuleHooks: list,
  migrations: list,
  patches: list,
  workflows: list,
  retainedMigrations: Schema.optionalKey(list),
  hookExceptions: Schema.optionalKey(reasons),
  pureCoreImports: Schema.optionalKey(list),
  imports: Schema.optionalKey(reasons),
  wiring: Schema.optionalKey(reasons),
  androidTransports: Schema.optionalKey(Schema.Struct({ covered: reasons, uncovered: reasons })),
});
const decode = Schema.decodeEffect(Schema.fromJsonString(manifest));
type Entry = typeof manifest.Type;
const sourceFile = /\.[cm]?[jt]sx?$/;
const testFile = /\.(test|testkit|spec|fixture)\.[cm]?[jt]sx?$|\/(?:test|testkit)\//;
const ignoredHook = /^(?:pnpm-lock\.yaml$|docs\/)|\/i18n\/translations\/|\.(md|snap)$/;
const under = (file: string, dir: string) => file === dir || file.startsWith(dir + "/");
const canonical = (file: string) =>
  !file.includes("\\") &&
  !/^[a-z]:/i.test(file) &&
  file.split("/").every((part) => part !== "" && part !== "." && part !== "..");
const split = (output: Buffer) => output.toString().split("\0").filter(Boolean);

const readRegistry = Effect.fn("forkRegistry.read")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dirname, "../..");
  const directory = path.join(root, "fork/registry");
  const names = (yield* fs.readDirectory(directory)).filter((name) => name.endsWith(".json"));
  const entries = yield* Effect.forEach(names, (name) =>
    Effect.gen(function* () {
      const entry = yield* decode(yield* fs.readFileString(path.join(directory, name)));
      if (name !== entry.id + ".json") return yield* Effect.fail(`Invalid registry id in ${name}`);
      return entry;
    }),
  );
  const files = new Set<string>();
  const untracked = new Set<string>();
  for (const row of split(
    yield* git(root, ["ls-files", "-t", "-co", "--exclude-standard", "-z"]),
  )) {
    const file = row.slice(2);
    if (row.startsWith("? ")) untracked.add(file);
    if (!row.startsWith("S ")) files.add(file);
  }
  for (const file of split(yield* git(root, ["ls-files", "--deleted", "-z"]))) files.delete(file);
  return { entries, root, files, untracked, path, fs };
});

const upstreamBase = Effect.fn("forkRegistry.upstreamBase")(function* (
  root: string,
  upstream?: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const command = ChildProcess.make(
    "python3",
    [
      "-I",
      "scripts/fork-footprint.py",
      "--print-upstream",
      ...(upstream === undefined ? [] : ["--upstream", upstream]),
    ],
    { cwd: root },
  );
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(command);
      const [output, code] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(handle.all)), handle.exitCode],
        { concurrency: 2 },
      );
      const sha = output.trim();
      if (code !== 0 || !/^[a-f0-9]{40}$/.test(sha))
        return yield* Effect.fail(`Invalid upstream: ${sha}`);
      return sha;
    }),
  );
});

export function inventory(diff: readonly string[], untracked: ReadonlySet<string>) {
  const added = new Set(untracked);
  const modified = new Set<string>();
  for (let i = 0; i < diff.length; i += 2) {
    const status = diff[i];
    const file = diff[i + 1];
    if (!file || (status !== "A" && status !== "M" && status !== "D" && status !== "T")) {
      throw new Error(`Unexpected git diff entry: ${status} ${file}`);
    }
    if (status === "A") added.add(file);
    else if (status !== "D") modified.add(file);
  }
  return { added, modified };
}

export function checkOwnership(
  entries: readonly Entry[],
  files: ReadonlySet<string>,
  changes: ReturnType<typeof inventory>,
) {
  const { added, modified } = changes;
  const failures: string[] = [];
  const owners = new Map<string, string>();
  const registered = new Set<string>();
  const tags = new Map<string, Entry>();
  for (const mod of entries) {
    const { id } = mod;
    for (const tag of mod.markerTags) {
      if (tags.has(tag)) failures.push(`Duplicate marker tag: ${tag}`);
      tags.set(tag, mod);
    }
    const owned = [
      ...mod.paths,
      ...mod.packages,
      ...mod.migrations,
      ...mod.patches,
      ...mod.workflows,
    ];
    const experimental = mod.status === "experimental";
    if (experimental && !mod.branch.startsWith("feature/"))
      failures.push(`[${id}] invalid experimental branch`);
    for (const target of [...owned, ...(mod.retainedMigrations ?? [])]) {
      const retained = mod.retainedMigrations?.includes(target);
      if (
        retained &&
        (!experimental ||
          !/^apps\/server\/src\/persistence\/ForkMigrations\/\d+_\w+\.ts$/.test(target))
      ) {
        failures.push(`[${id}] invalid retained migration: ${target}`);
      }
      const matches = files.has(target)
        ? [target]
        : [...files].filter((file) => under(file, target));
      if (!canonical(target)) failures.push(`[${id}] invalid path: ${target}`);
      if (experimental && !retained) {
        if (matches.length) failures.push(`[${id}] experimental path present: ${target}`);
        continue;
      }
      if (!matches.length) failures.push(`[${id}] missing path: ${target}`);
      for (const file of matches) {
        if (!added.has(file)) {
          if (
            !modified.has(file) ||
            (!mod.patches.includes(file) && !mod.workflows.includes(file))
          ) {
            failures.push(`[${id}] ownership includes upstream file: ${file}`);
          }
          continue;
        }
        if (owners.has(file))
          failures.push(`${file}: multiple owners (${owners.get(file)}, ${id})`);
        owners.set(file, id);
      }
    }
    if (experimental) continue;
    for (const hook of [...mod.upstreamHooks, ...Object.keys(mod.hookExceptions ?? {})]) {
      if (!canonical(hook) || !modified.has(hook))
        failures.push(`[${id}] stale upstream hook: ${hook}`);
      registered.add(hook);
    }
  }
  for (const file of added) if (!owners.has(file)) failures.push(`${file}: no fork owner`);
  for (const file of modified) {
    if (!testFile.test(file) && !ignoredHook.test(file) && !registered.has(file))
      failures.push(`${file}: unregistered upstream change`);
  }
  for (const mod of entries) {
    for (const file of mod.crossModuleHooks) {
      if (!canonical(file) || !owners.has(file) || owners.get(file) === mod.id)
        failures.push(`[${mod.id}] invalid cross-module hook: ${file}`);
    }
  }
  return { failures, owners, tags };
}

function coreFiles(mod: Entry, files: ReadonlySet<string>, failures: string[]) {
  const cores = new Map<string, string>();
  for (const core of mod.pureCorePaths) {
    const matches = [...files].filter(
      (file) => under(file, core) && sourceFile.test(file) && !testFile.test(file),
    );
    if (!canonical(core) || !matches.length)
      failures.push(`[${mod.id}] missing or empty pure core: ${core}`);
    for (const file of matches) cores.set(file, core);
  }
  return cores;
}

export function checkCatalogSync(
  entries: readonly Entry[],
  doc: string,
  options: {
    readonly label: string;
    readonly splitHeading: string;
    readonly linkPattern: RegExp;
  },
) {
  const failures: string[] = [];
  const [stable, experimental] = doc.split(options.splitHeading);
  for (const [status, section] of [
    ["stable", stable],
    ["experimental", experimental],
  ] as const) {
    const documented = [...(section ?? "").matchAll(options.linkPattern)].map((match) => match[1]);
    const expected = entries.filter((mod) => mod.status === status).map((mod) => mod.id);
    if (!expected.length || documented.sort().join(",") !== expected.sort().join(",")) {
      failures.push(`${options.label} ${status} module list does not match the registry`);
    }
  }
  return failures;
}

export const checkRegistry = Effect.fn("forkRegistry.check")(function* (upstream?: string) {
  const { entries, files, untracked, root, fs, path } = yield* readRegistry();
  const sha = yield* upstreamBase(root, upstream);
  const changes = inventory(
    split(yield* git(root, ["diff", "--name-status", "--no-renames", "-z", sha, "--"])),
    untracked,
  );
  const { failures, owners, tags } = checkOwnership(entries, files, changes);
  const markers = yield* git(root, [
    "grep",
    "--untracked",
    "-z",
    "-I",
    "-E",
    "(//|/\\*)[[:space:]]*fork\\([a-z0-9-]+\\)",
    "--",
    "apps",
    "packages",
    "scripts",
  ]);
  for (const line of markers.toString().split("\n")) {
    const [file, code] = line.split("\0");
    if (!file || !code) continue;
    for (const [, tag] of code.matchAll(/(?:\/\/|\/\*)\s*fork\(([a-z0-9-]+)\)/g)) {
      const mod = tags.get(tag ?? "");
      if (!mod || mod.status === "experimental")
        failures.push(`${file}: unknown or experimental marker ${tag}`);
      else if (
        !testFile.test(file) &&
        owners.get(file) !== mod.id &&
        !(owners.has(file) ? mod.crossModuleHooks : mod.upstreamHooks).includes(file)
      ) {
        failures.push(`${file}: unregistered hook for ${mod.id}`);
      }
    }
  }
  const featuresDoc = yield* fs.readFileString(path.join(root, "docs/fork/FEATURES.md"));
  failures.push(
    ...checkCatalogSync(entries, featuresDoc, {
      label: "FEATURES.md",
      splitHeading: "## Experimental modules",
      linkPattern: /^\|\s*\[`([a-z0-9-]+)`\]\(\.\.\/\.\.\/fork\/registry\/\1\.json\)/gm,
    }),
  );
  const readmeDoc = yield* fs.readFileString(path.join(root, ".github/README.md"));
  failures.push(
    ...checkCatalogSync(entries, readmeDoc, {
      label: ".github/README.md",
      splitHeading: "## מודולים ניסיוניים",
      linkPattern: /\[`([a-z0-9-]+)`\]\(\.\.\/fork\/registry\/\1\.json\)/g,
    }),
  );
  for (const mod of entries) {
    if (mod.status !== "stable") continue;
    for (const [file, core] of coreFiles(mod, files, failures)) {
      if (owners.get(file) !== mod.id) failures.push(`${file}: core must belong to ${mod.id}`);
      const contents = yield* fs.readFileString(path.join(root, file));
      inspectSource(
        file,
        contents,
        true,
        (spec) => {
          if (!coreImportAllowed(spec, file, core, mod.pureCoreImports ?? [], path))
            failures.push(`${file}: pure core imports ${spec}`);
        },
        (message) => failures.push(`${file}: ${message}`),
      );
    }
  }
  if (failures.length) return yield* Effect.fail(failures.join("\n"));
  yield* Effect.log(
    `Fork registry passed (${entries.filter((m) => m.status === "stable").length} stable, ${entries.filter((m) => m.status === "experimental").length} experimental, ${changes.added.size} added, ${changes.modified.size} modified against ${sha}).`,
  );
});

const gatewayPackage = /^packages\/gateway-auth-[^/]+(?:\/|$)/;
const gatewayImport = /^@t3tools\/gateway-auth-/;

export const checkGateway = Effect.fn("forkRegistry.gateway")(function* () {
  const { entries, files, root, fs, path } = yield* readRegistry();
  const gateway = entries.find((mod) => mod.id === "gateway-auth");
  if (!gateway?.imports || !gateway.wiring || !gateway.androidTransports)
    return yield* Effect.fail("Missing gateway manifest");
  const { imports, wiring, androidTransports } = gateway;
  const failures: string[] = [];
  for (const section of [imports, wiring, androidTransports.covered, androidTransports.uncovered]) {
    if (!Object.keys(section).length) failures.push("Empty gateway manifest section");
    for (const file of Object.keys(section)) {
      if (!canonical(file) || !files.has(file)) failures.push(`${file}: invalid gateway entry`);
    }
  }
  const apps = new Set<string>();
  const packageName = Schema.decodeEffect(Schema.fromJsonString(Schema.Struct({ name: text })));
  for (const file of files) {
    if (/^apps\/[^/]+\/package\.json$/.test(file))
      apps.add((yield* packageName(yield* fs.readFileString(path.join(root, file)))).name);
  }
  const cores = coreFiles(gateway, files, failures);
  for (const file of files) {
    if (
      /^packages\/gateway-auth-[^/]+\/src\/core\//.test(file) &&
      sourceFile.test(file) &&
      !testFile.test(file) &&
      !cores.has(file)
    ) {
      failures.push(`${file}: undeclared gateway core`);
    }
  }
  const resolve = sourceResolver(root, path, files);
  const seen = new Set<string>();
  const marked = new Set<string>();
  const references = new Map<string, Set<string>>();
  const exports = new Map<string, Set<string>>();
  const barrels = new Set<string>();
  const sources = [...files].filter((file) => sourceFile.test(file) && !file.startsWith(".repos/"));
  yield* Effect.forEach(
    sources,
    (file) =>
      Effect.gen(function* () {
        const contents = yield* fs.readFileString(path.join(root, file));
        if (/\/\/\s*fork\(gateway-auth\):/.test(contents)) marked.add(file);
        const isPackage = gatewayPackage.test(file);
        const core = cores.get(file);
        const report = (message: string) => failures.push(`${file}: ${message}`);
        inspectSource(
          file,
          contents,
          !!core,
          (spec, reexport) => {
            const target = resolve(file, spec);
            const name = spec
              .split("/")
              .slice(0, spec.startsWith("@") ? 2 : 1)
              .join("/");
            if (isPackage) {
              if (target.startsWith("apps/") || apps.has(name))
                report(`gateway package imports application code from ${spec}`);
              if (core && !coreImportAllowed(spec, file, core, [], path))
                report(`pure core imports ${spec}`);
              return;
            }
            if (gatewayImport.test(spec) || gatewayPackage.test(target)) {
              seen.add(file);
              if (reexport) barrels.add(file);
            } else if (files.has(target)) {
              const users = references.get(target) ?? new Set<string>();
              users.add(file);
              references.set(target, users);
              if (reexport) {
                const parents = exports.get(target) ?? new Set<string>();
                parents.add(file);
                exports.set(target, parents);
              }
            }
          },
          report,
        );
      }),
    { concurrency: 8, discard: true },
  );
  for (const barrel of barrels) {
    for (const parent of exports.get(barrel) ?? []) barrels.add(parent);
    for (const user of references.get(barrel) ?? []) {
      if (!gateway.paths.some((owned) => under(user, owned))) seen.add(user);
    }
  }
  for (const file of seen) {
    if (!Object.hasOwn(imports, file) || !marked.has(file))
      failures.push(`${file}: gateway import is missing a manifest entry or marker`);
  }
  for (const file of Object.keys(wiring))
    if (!marked.has(file)) failures.push(`${file}: missing gateway wiring marker`);
  for (const file of Object.keys(imports))
    if (!seen.has(file)) failures.push(`${file}: stale gateway import`);
  if (failures.length) return yield* Effect.fail(failures.join("\n"));
  yield* Effect.log(`Gateway auth boundaries passed (${seen.size} application files).`);
});
