// Bun build plugin for the T3 server. Only touch the verified source sites.
import * as NodeURL from "node:url";

const pty = NodeURL.fileURLToPath(new URL("./bun-pty.mjs", import.meta.url));
const edits = {
  "/packages/shared/src/HostProcess.ts": [
    "defaultValue: () => process.execPath,",
    'defaultValue: () => process.execPath.replace(/bun$/, "t3"),',
  ],
  "/apps/server/src/config.ts": [
    'const bundledClient = resolve(join(import.meta.dirname, "client"));',
    'const bundledClient = resolve(process.env.T3_BUN_CLIENT ?? join(import.meta.dirname, "client"));',
  ],
  "/apps/server/src/terminal/NodePtyAdapter.ts": ['requireForNodePty("node-pty")', "bunPty"],
  "/apps/server/src/observability/HeapAttribution.ts": [
    "NodeV8.getHeapStatistics().used_heap_size",
    "process.memoryUsage().heapUsed",
  ],
  "/apps/server/src/process/ProcessLauncher.ts": [
    'if ((yield* HostProcess.Platform) !== "linux") return fallback;',
    'if (process.versions.bun || (yield* HostProcess.Platform) !== "linux") return fallback;',
  ],
};

export function adapt(path, source) {
  const edit = edits[path];
  if (!edit) return source;
  const [before, after] = edit;
  if (source.includes(after) && !source.includes(before)) return source;
  if (source.split(before).length !== 2) throw Error("Unexpected source in " + path);
  const prefix = after === "bunPty" ? `import * as bunPty from ${JSON.stringify(pty)};\n` : "";
  if (path.endsWith("/HostProcess.ts")) {
    if (!source.includes("defaultValue: () => NodeSea.isSea(),"))
      throw Error("Missing executable check");
    source = source.replace("defaultValue: () => NodeSea.isSea(),", "defaultValue: () => true,");
  }
  return prefix + source.replace(before, after);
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
        build.onLoad(
          { filter: /\/(HostProcess|config|HeapAttribution|ProcessLauncher|NodePtyAdapter)\.ts$/ },
          async ({ path }) => {
            const key = path.slice(root.length);
            if (!path.startsWith(root + "/") || !Object.hasOwn(edits, key)) return;
            const contents = adapt(key, await Bun.file(path).text());
            seen.add(key);
            return { contents, loader: "ts" };
          },
        );
      },
    },
    verify() {
      for (const key of Object.keys(edits)) if (!seen.has(key)) throw Error("Missing " + key);
    },
  };
}
