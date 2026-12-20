#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A one-shot CI check; synchronous Node APIs keep it small.
// Fails when a committed GT catalog drifts from the source: `gt generate --check` would write a
// different en.json, or a locale catalog's keys differ from en.json. Needs no GT credentials or network.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";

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

for (const [catalog, cli] of CATALOGS) {
  // The gt CLI runs through Node because the `.bin/gt` shim is a shell script Windows cannot spawn.
  const gt = NodeChildProcess.spawnSync(
    process.execPath,
    [NodePath.join(root, cli, "node_modules/gt/bin/main.js"), "generate", "--check"],
    { cwd: NodePath.join(root, catalog), encoding: "utf8" },
  );
  if (gt.status !== 0) {
    failed = true;
    console.error(`${catalog}: catalogs are out of date\n${gt.stdout}${gt.stderr}`);
  }
}

if (failed) {
  console.error(
    "\nRegenerate the affected catalog using its GT workspace, then translate any new keys.",
  );
  process.exitCode = 1;
} else {
  console.log(
    `i18n catalogs match the source in ${CATALOGS.map(([catalog]) => catalog).join(", ")}.`,
  );
}
