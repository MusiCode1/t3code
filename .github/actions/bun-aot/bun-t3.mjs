// Bun build plugin for the T3 server. Only touch the verified source sites.
import * as NodeURL from "node:url";

import { serverBuildDefines } from "../../../scripts/lib/server-build-defines.ts";

export function bunDefines() {
  return { ...serverBuildDefines, __T3_BUN_AOT__: "true" };
}

const pty = NodeURL.fileURLToPath(new URL("./bun-pty.mjs", import.meta.url));
const ptyImport = `import * as bunPty from ${JSON.stringify(pty)};\n`;
const edits = {
  "/packages/shared/src/HostProcess.ts": [
    [
      "defaultValue: () => process.execPath,",
      'defaultValue: () => process.execPath.replace(/bun$/, "t3"),',
    ],
    ["defaultValue: () => NodeSea.isSea(),", "defaultValue: () => true,"],
  ],
  "/apps/server/src/config.ts": [
    [
      'const bundledClient = resolve(join(import.meta.dirname, "client"));',
      'const bundledClient = resolve(process.env.T3_BUN_CLIENT ?? join(import.meta.dirname, "client"));',
    ],
  ],
  "/apps/server/src/terminal/NodePtyAdapter.ts": [
    [
      'requireForNodePty("node-pty") as typeof import("node-pty")',
      'bunPty as typeof import("node-pty")',
    ],
  ],
  "/apps/server/src/observability/HeapAttribution.ts": [
    ["NodeV8.getHeapStatistics().used_heap_size", "process.memoryUsage().heapUsed"],
  ],
  "/apps/server/src/process/ProcessLauncher.ts": [
    [
      'if ((yield* HostProcess.Platform) !== "linux") return fallback;',
      'if (process.versions.bun || (yield* HostProcess.Platform) !== "linux") return fallback;',
    ],
  ],
};
export const targets = Object.keys(edits);
const filter = new RegExp(
  `/(?:${targets.map((key) => key.split("/").at(-1).slice(0, -3)).join("|")})\\.ts$`,
);

function state(path, source) {
  const count = (text) => source.split(text).length - 1;
  const applied = edits[path].map(([before, after]) => {
    if (count(before) + count(after) !== 1) throw Error(`Unexpected source in ${path}: ${before}`);
    return source.includes(after);
  });
  if (
    path.endsWith("/NodePtyAdapter.ts") &&
    (count("import * as bunPty") !== Number(applied[0]) || count(ptyImport) !== Number(applied[0]))
  ) {
    throw Error("Unexpected Bun PTY import in " + path);
  }
  if (applied.some(Boolean) && !applied.every(Boolean))
    throw Error("Mixed Bun adaptation in " + path);
  return applied[0];
}

export function adapt(path, source) {
  if (!Object.hasOwn(edits, path) || state(path, source)) return source;
  for (const [before, after] of edits[path]) source = source.replace(before, () => after);
  if (path.endsWith("/NodePtyAdapter.ts")) source = ptyImport + source;
  if (!state(path, source)) throw Error("Failed Bun adaptation in " + path);
  return source;
}

export function t3Plugin(root) {
  const seen = new Set();
  return {
    plugin: {
      name: "t3-bun",
      setup(build) {
        build.onResolve({ filter: /^node:sea$/ }, () => ({ path: "sea", namespace: "t3" }));
        build.onLoad({ filter: /^sea$/, namespace: "t3" }, () => ({
          contents:
            'export const isSea = () => false; export function getAssetKeys(){throw Error("No Node SEA")}; export const getRawAsset = getAssetKeys;',
          loader: "js",
        }));
        build.onLoad({ filter }, async ({ path }) => {
          const key = path.slice(root.length);
          if (!path.startsWith(root + "/") || !Object.hasOwn(edits, key)) return;
          const contents = adapt(key, await Bun.file(path).text());
          seen.add(key);
          return { contents, loader: "ts" };
        });
      },
    },
    verify() {
      for (const key of targets) if (!seen.has(key)) throw Error("Missing " + key);
    },
  };
}
