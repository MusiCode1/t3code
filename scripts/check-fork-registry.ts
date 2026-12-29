// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Static source inspection, outside application runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

interface ForkModuleEntry {
  readonly id: string;
  readonly title: string;
  readonly status: "stable" | "experimental";
  readonly branch: string;
  readonly summary: string;
  readonly markerTags: readonly string[];
  readonly packages: readonly string[];
  readonly paths: readonly string[];
  readonly pureCorePaths: readonly string[];
  readonly upstreamHooks: readonly string[];
  readonly migrations: readonly string[];
  readonly retainedMigrations?: readonly string[];
  readonly patches: readonly string[];
  readonly workflows: readonly string[];
}

const root = NodePath.resolve(import.meta.dirname, "..");
const registryDir = NodePath.join(root, "fork/registry");
const featuresDocPath = NodePath.join(root, "docs/fork/FEATURES.md");

const failures: string[] = [];

function checkExists(moduleId: string, kind: string, relPath: string) {
  if (!NodeFS.existsSync(NodePath.join(root, relPath))) {
    failures.push(`[${moduleId}] missing ${kind}: ${relPath}`);
  }
}

function isUnderAny(file: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => {
    const clean = prefix.replace(/\/+$/, "");
    return file === clean || file.startsWith(`${clean}/`);
  });
}

function isTestFile(file: string): boolean {
  return /\.(test|testkit|spec|fixture)\.[cm]?[jt]sx?$/.test(file);
}

const registryFiles = NodeFS.readdirSync(registryDir)
  .filter((name) => name.endsWith(".json"))
  .sort();

if (registryFiles.length === 0) {
  failures.push("fork/registry contains no module JSON files.");
}

const modules: ForkModuleEntry[] = [];
const tagOwner = new Map<string, ForkModuleEntry>();

for (const fileName of registryFiles) {
  const fullPath = NodePath.join(registryDir, fileName);
  const expectedId = fileName.slice(0, -".json".length);
  const entry = JSON.parse(NodeFS.readFileSync(fullPath, "utf8")) as ForkModuleEntry;

  if (entry.id !== expectedId) {
    failures.push(`${fileName}: id "${entry.id}" must match filename "${expectedId}"`);
  }
  if (entry.status !== "stable" && entry.status !== "experimental") {
    failures.push(`[${entry.id}] invalid status "${String(entry.status)}"`);
  }
  if (!entry.title.trim() || !entry.summary.trim() || !entry.branch.trim()) {
    failures.push(`[${entry.id}] title, summary, and branch must be non-empty`);
  }

  for (const tag of entry.markerTags) {
    const existing = tagOwner.get(tag);
    if (existing) {
      failures.push(`markerTag "${tag}" is claimed by both "${existing.id}" and "${entry.id}"`);
    } else {
      tagOwner.set(tag, entry);
    }
  }

  if (entry.status === "stable") {
    for (const rel of entry.packages) checkExists(entry.id, "package", rel);
    for (const rel of entry.paths) checkExists(entry.id, "path", rel);
    for (const rel of entry.pureCorePaths) checkExists(entry.id, "pureCorePath", rel);
    for (const rel of entry.upstreamHooks) checkExists(entry.id, "upstreamHook", rel);
    for (const rel of entry.migrations) checkExists(entry.id, "migration", rel);
    for (const rel of entry.patches) checkExists(entry.id, "patch", rel);
    for (const rel of entry.workflows) checkExists(entry.id, "workflow", rel);
  } else {
    if (!entry.branch.startsWith("feature/")) {
      failures.push(`[${entry.id}] experimental module branch must start with "feature/"`);
    }
    for (const rel of [...entry.packages, ...entry.paths]) {
      if (NodeFS.existsSync(NodePath.join(root, rel))) {
        failures.push(
          `[${entry.id}] experimental path "${rel}" must not exist on the main fork branch`,
        );
      }
    }
    for (const rel of entry.retainedMigrations ?? []) {
      checkExists(entry.id, "retainedMigration", rel);
    }
  }

  modules.push(entry);
}

// Inspect every `// fork(<tag>)` or `/* fork(<tag>)` marker in apps/, packages/, scripts/.
const grepOut = NodeChildProcess.execFileSync(
  "git",
  [
    "grep",
    "--untracked",
    "-n",
    "-I",
    "-E",
    "(//|/\\*)[[:space:]]*fork\\([a-z0-9-]+\\)",
    "--",
    "apps",
    "packages",
    "scripts",
  ],
  { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
);

const seenUpstreamHooks = new Map<string, Set<string>>();
for (const mod of modules) {
  seenUpstreamHooks.set(mod.id, new Set());
}

const ignoredMarkerFiles = new Set([
  "scripts/check-gateway-auth.ts",
  "scripts/check-fork-registry.ts",
]);

const markerPattern = /(?:\/\/|\/\*)\s*fork\(([a-z0-9-]+)\)/g;
for (const line of grepOut.split("\n")) {
  if (!line) continue;
  const firstColon = line.indexOf(":");
  if (firstColon === -1) continue;
  const file = line.slice(0, firstColon);
  if (ignoredMarkerFiles.has(file)) continue;

  for (const match of line.matchAll(markerPattern)) {
    const tag = match[1];
    if (!tag) continue;
    const owner = tagOwner.get(tag);
    if (!owner) {
      failures.push(`${file}: unregistered fork marker tag "fork(${tag})"`);
      continue;
    }
    if (owner.status === "experimental") {
      failures.push(
        `${file}: marker "fork(${tag})" belongs to experimental module "${owner.id}" (branch ${owner.branch})`,
      );
      continue;
    }
    if (isTestFile(file)) continue;
    if (isUnderAny(file, [...owner.packages, ...owner.paths])) continue;

    seenUpstreamHooks.get(owner.id)?.add(file);
    if (!owner.upstreamHooks.includes(file)) {
      failures.push(
        `${file}: fork(${tag}) marker is not listed in fork/registry/${owner.id}.json upstreamHooks`,
      );
    }
  }
}

for (const mod of modules) {
  if (mod.status !== "stable") continue;
  const seen = seenUpstreamHooks.get(mod.id) ?? new Set<string>();
  for (const hook of mod.upstreamHooks) {
    if (!seen.has(hook)) {
      failures.push(
        `[${mod.id}] stale upstreamHook (no matching fork(${mod.markerTags.join("|")}) marker found): ${hook}`,
      );
    }
  }
}

// Enforce pure-core boundaries on declared pureCorePaths.
const forbiddenCoreImport =
  /from\s+["'](node:(?:fs(?:\/promises)?|child_process|http|https|http2|net|tls|dgram|dns|os|process|worker_threads|cluster|inspector|readline)|apps\/)/;
const forbiddenCoreToken =
  /\b(fetch|WebSocket|XMLHttpRequest|setTimeout|setInterval|window|document)\b|\bDate\.now\b|\bprocess\.env\b/;

function collectSourceFiles(dirOrFile: string): string[] {
  const full = NodePath.join(root, dirOrFile);
  if (!NodeFS.existsSync(full)) return [];
  const stat = NodeFS.statSync(full);
  if (stat.isFile()) return [dirOrFile];
  const out: string[] = [];
  for (const entry of NodeFS.readdirSync(full, { withFileTypes: true })) {
    const child = NodePath.join(dirOrFile, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectSourceFiles(child));
    } else if (/\.[cm]?[jt]sx?$/.test(entry.name) && !isTestFile(child)) {
      out.push(child);
    }
  }
  return out;
}

for (const mod of modules) {
  if (mod.status !== "stable") continue;
  for (const corePath of mod.pureCorePaths) {
    for (const file of collectSourceFiles(corePath)) {
      const content = NodeFS.readFileSync(NodePath.join(root, file), "utf8");
      if (forbiddenCoreImport.test(content)) {
        failures.push(`[${mod.id}] pureCore file imports I/O or app code: ${file}`);
      }
      const stripped = content
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/[^\n]*/g, "");
      const tokenMatch = forbiddenCoreToken.exec(stripped);
      if (tokenMatch) {
        failures.push(`[${mod.id}] pureCore file uses impure API "${tokenMatch[0]}": ${file}`);
      }
    }
  }
}

// Verify docs/fork/FEATURES.md documents every registered module.
if (!NodeFS.existsSync(featuresDocPath)) {
  failures.push("Missing docs/fork/FEATURES.md");
} else {
  const docText = NodeFS.readFileSync(featuresDocPath, "utf8");
  for (const mod of modules) {
    if (!docText.includes(`\`${mod.id}\``)) {
      failures.push(`docs/fork/FEATURES.md is missing module "\`${mod.id}\`"`);
    }
  }
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exitCode = 1;
} else {
  const stableCount = modules.filter((m) => m.status === "stable").length;
  const experimentalCount = modules.filter((m) => m.status === "experimental").length;
  console.log(
    `Fork registry check passed (${stableCount} stable modules, ${experimentalCount} experimental).`,
  );
}
