// The drift check runs before workspace dependencies are installed.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const target = NodeURL.fileURLToPath(new URL("../packages/voice-kit/", import.meta.url));
const sourceRepo = "https://github.com/MusiCode1/drive-coding";
const sourcePath = "packages/voice-kit/src";
const managed = ["src", "LICENSE", "SOURCE", "MANIFEST.json"];
const fullSha = /^[a-f0-9]{40}$/;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function isProductionPath(path) {
  const segments = path.split("/");
  return (
    !segments.some((segment) => /^(?:__tests__|__fixtures__|tests?|fixtures?)$/i.test(segment)) &&
    !/\.(?:test|spec)\.[^.]+$/i.test(segments.at(-1))
  );
}

function validatePath(path) {
  for (const segment of path.split("/")) {
    if (
      !segment ||
      /[. ]$|[\\<>:"|?*]|\p{Cc}/u.test(segment) ||
      /^\.git$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment)
    ) {
      throw new Error(`Unsafe Git path: ${JSON.stringify(path)}`);
    }
  }
}

function json(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function snapshot(gitDirectory, sha) {
  if (!fullSha.test(sha)) throw new Error("Source SHA must be a full lowercase Git SHA.");
  function git(...args) {
    try {
      return NodeChildProcess.execFileSync(
        "git",
        [`--git-dir=${gitDirectory}`, "--no-replace-objects", ...args],
        {
          env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
          maxBuffer: 32 * 1024 * 1024,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
    } catch (error) {
      throw new Error(
        `Cannot read source ${gitDirectory} at ${sha}: git ${args.join(" ")}\n${error.stderr ?? error.message}`,
        { cause: error },
      );
    }
  }

  if (git("cat-file", "-t", sha).toString().trim() !== "commit") {
    throw new Error(`Source SHA is not a commit: ${sha}`);
  }
  if (git("cat-file", "-t", `${sha}:${sourcePath}`).toString().trim() !== "tree") {
    throw new Error(`Source path is not a Git tree: ${sourcePath}`);
  }

  function regularBlobs(tree, ...pathspec) {
    const listing = decoder.decode(git("ls-tree", "-r", "-z", tree, ...pathspec));
    const blobs = new Map();
    for (const entry of listing.split("\0").slice(0, -1)) {
      const separator = entry.indexOf("\t");
      const path = entry.slice(separator + 1);
      if (!isProductionPath(path)) continue;
      validatePath(path);
      const [mode, type, oid] = entry.slice(0, separator).split(" ");
      if ((mode !== "100644" && mode !== "100755") || type !== "blob") {
        throw new Error(`Source entry is not a regular Git blob: ${path} (${mode} ${type})`);
      }
      blobs.set(path, git("cat-file", "blob", oid));
    }
    return blobs;
  }

  const production = regularBlobs(`${sha}:${sourcePath}`);
  if (production.size === 0) throw new Error("Source tree has no production files.");
  const license = regularBlobs(sha, "--", "LICENSE").get("LICENSE");
  if (!license?.length) throw new Error(`Missing source LICENSE at ${sha}`);

  return new Map([
    ["LICENSE", license],
    ["SOURCE", Buffer.from(json({ repository: sourceRepo, path: sourcePath, sha }))],
    ...Array.from(production, ([path, bytes]) => [`src/${path}`, bytes]),
  ]);
}

function hashes(files) {
  return Object.fromEntries(
    Array.from(files.keys())
      .sort()
      .map((path) => [path, NodeCrypto.createHash("sha256").update(files.get(path)).digest("hex")]),
  );
}

function stat(path) {
  return NodeFS.lstatSync(path, { throwIfNoEntry: false });
}

function readFile(path) {
  if (!stat(path)?.isFile()) throw new Error(`Expected a regular file: ${path}`);
  return NodeFS.readFileSync(path);
}

function collectFiles(directory) {
  const files = new Map();
  function visit(path) {
    const absolute = NodePath.join(directory, path);
    if (stat(absolute)?.isDirectory()) {
      for (const entry of NodeFS.readdirSync(absolute)) visit(`${path}/${entry}`);
    } else {
      files.set(path, readFile(absolute));
    }
  }

  if (!stat(directory)?.isDirectory()) throw new Error(`Expected directory: ${directory}`);
  if (!stat(NodePath.join(directory, "src"))?.isDirectory()) {
    throw new Error("Drift: src is missing or is not a directory.");
  }
  for (const path of ["src", "LICENSE", "SOURCE"]) visit(path);
  return files;
}

function check(directory, sourceGitDirectory) {
  const manifest = readFile(NodePath.join(directory, "MANIFEST.json"));
  const expected = JSON.parse(manifest.toString());
  const files = collectFiles(directory);
  const actual = hashes(files);
  const differences = [];
  for (const path of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
    if (!Object.hasOwn(expected, path)) differences.push(`added ${path}`);
    else if (!Object.hasOwn(actual, path)) differences.push(`missing ${path}`);
    else if (expected[path] !== actual[path]) differences.push(`changed ${path}`);
  }
  if (differences.length > 0) throw new Error(`Drift:\n${differences.join("\n")}`);

  const source = JSON.parse(files.get("SOURCE").toString());
  if (
    source.repository !== sourceRepo ||
    source.path !== sourcePath ||
    typeof source.sha !== "string" ||
    !fullSha.test(source.sha)
  ) {
    throw new Error("Invalid SOURCE provenance.");
  }
  if (sourceGitDirectory) {
    const upstream = snapshot(sourceGitDirectory, source.sha);
    if (!manifest.equals(Buffer.from(json(hashes(upstream))))) {
      throw new Error(`MANIFEST.json differs from Git source at ${source.sha}.`);
    }
  }
  return files.size - 2;
}

function sync(gitDirectory, sha) {
  if (!stat(target)?.isDirectory()) throw new Error(`Expected directory: ${target}`);

  const staging = NodePath.join(target, ".sync-voice-kit");
  NodeFS.mkdirSync(staging, { mode: 0o700 });
  const next = NodePath.join(staging, "next");
  const backup = NodePath.join(staging, "previous");
  const moved = [];
  const installed = [];
  let preserveBackup = false;
  try {
    const hadSnapshot = managed.some((path) => stat(NodePath.join(target, path)));
    if (hadSnapshot) check(target, gitDirectory);

    const files = snapshot(gitDirectory, sha);
    files.set("MANIFEST.json", Buffer.from(json(hashes(files))));
    for (const [path, bytes] of files) {
      const file = NodePath.join(next, path);
      NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
      NodeFS.writeFileSync(file, bytes, { flag: "wx" });
    }
    const count = check(next, gitDirectory);

    NodeFS.mkdirSync(backup);
    if (hadSnapshot) {
      for (const path of managed) {
        NodeFS.renameSync(NodePath.join(target, path), NodePath.join(backup, path));
        moved.push(path);
      }
    }
    for (const path of managed) {
      NodeFS.renameSync(NodePath.join(next, path), NodePath.join(target, path));
      installed.push(path);
    }
    console.log(`Synced voice-kit at ${sha}: ${count} production files.`);
  } catch (error) {
    try {
      for (const path of installed.reverse())
        NodeFS.renameSync(NodePath.join(target, path), NodePath.join(next, path));
      for (const path of moved.reverse())
        NodeFS.renameSync(NodePath.join(backup, path), NodePath.join(target, path));
    } catch (restoreError) {
      preserveBackup = true;
      throw new AggregateError([error, restoreError], `Recovery files remain in ${staging}.`, {
        cause: restoreError,
      });
    }
    throw error;
  } finally {
    if (!preserveBackup) NodeFS.rmSync(staging, { recursive: true, force: true });
  }
}

function sourceGitDirectory(repository) {
  try {
    return NodeChildProcess.execFileSync(
      "git",
      ["-C", repository, "rev-parse", "--absolute-git-dir"],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    ).trimEnd();
  } catch (error) {
    throw new Error(
      `Cannot open source Git repository ${repository}: ${error.stderr ?? error.message}`,
      { cause: error },
    );
  }
}

try {
  const [command, argument, ...extra] = process.argv.slice(2);
  if (extra.length === 0 && command === "--check") {
    const count = check(target, argument === undefined ? undefined : sourceGitDirectory(argument));
    console.log(`voice-kit check passed: ${count} production files.`);
  } else if (extra.length === 0 && command && argument) {
    sync(sourceGitDirectory(command), argument);
  } else {
    throw new Error("Usage: sync-voice-kit.sh <source-repo> <full-sha> | --check [<source-repo>]");
  }
} catch (error) {
  console.error(error instanceof AggregateError ? error : error.message);
  process.exitCode = 1;
}
