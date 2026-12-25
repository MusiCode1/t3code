#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A one-shot CI check; synchronous Node APIs keep it small.
// Fails when a committed GT catalog drifts from the source: `gt generate --check` would write a
// different en.json, or a locale catalog's keys differ from en.json. Needs no GT credentials or network.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

const CATALOGS = [
  ["apps/web", "apps/web"],
  ["apps/mobile", "apps/mobile"],
  ["apps/desktop", "apps/desktop"],
  // fork(gateway-auth): Check package-owned renderer copy with the web workspace's pinned GT.
  ["packages/gateway-auth-electron", "apps/web"],
  ["packages/gateway-auth-react-native", "apps/mobile"],
] as const;
const root = NodePath.resolve(import.meta.dirname, "..");
let failed = false;
let drifted = false;

const gtCliExists = (cwd: string) =>
  Effect.runPromise(
    FileSystem.FileSystem.use((fs) =>
      fs.exists(NodePath.join(cwd, "node_modules/gt/bin/main.js")),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

for (const [catalog, cli] of CATALOGS) {
  if (!(await gtCliExists(NodePath.join(root, cli)))) {
    failed = true;
    console.error(
      `${catalog}: GT CLI is missing. Install this app's dependencies before checking catalogs.`,
    );
    continue;
  }
  // The gt CLI runs through Node because the `.bin/gt` shim is a shell script Windows cannot spawn.
  const gt = NodeChildProcess.spawnSync(
    process.execPath,
    [NodePath.join(root, cli, "node_modules/gt/bin/main.js"), "generate", "--check"],
    { cwd: NodePath.join(root, catalog), encoding: "utf8" },
  );
  if (gt.status !== 0) {
    failed = true;
    if (gt.error || gt.signal) {
      console.error(`${catalog}: GT check did not complete: ${gt.error?.message ?? gt.signal}`);
      continue;
    }
    drifted = true;
    console.error(`${catalog}: catalog check failed\n${gt.stdout}${gt.stderr}`);
  }
}

if (failed) {
  if (drifted) {
    console.error(
      "\nRegenerate the affected catalog using its GT workspace, then translate any new keys.",
    );
  }
  process.exitCode = 1;
} else {
  console.log(
    `i18n catalogs match the source in ${CATALOGS.map(([catalog]) => catalog).join(", ")}.`,
  );
}
