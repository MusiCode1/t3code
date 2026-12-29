import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { t3Plugin } from "./bun-t3.mjs";

if (Bun.version !== "1.5.0") throw Error("Expected Bun 1.5.0");
const root = await NodeFSP.realpath(".");
const dir = NodePath.join(root, "node_modules/.t3-bun-aot");
await NodeFSP.mkdir(dir, { recursive: true });

const bundle = NodePath.join(dir, "server.mjs");
const { plugin, verify } = t3Plugin(root);
const result = await Bun.build({
  entrypoints: [NodePath.join(root, "apps/server/src/bin.ts")],
  target: "bun",
  define: {
    __T3_BUN_AOT__: "true",
    __T3CODE_SERVER_ASSETS__: JSON.stringify(
      Object.fromEntries(
        await Promise.all(
          Array.from(
            new Bun.Glob("**/*.raw.{html,js,mjs,cjs}").scanSync({
              cwd: NodePath.join(root, "apps/server/src"),
            }),
          )
            .sort()
            .map(async (key) => [
              key,
              await Bun.file(NodePath.join(root, "apps/server/src", key)).text(),
            ]),
        ),
      ),
    ),
    __T3CODE_PI_MCP_EXTENSION__: JSON.stringify(
      await Bun.file(NodePath.join(root, "packages/provider-pi/src/server/mcpExtension.ts")).text(),
    ),
  },
  plugins: [plugin],
});
verify();
if (result.outputs.length !== 1) throw Error("Unexpected extra assets");
await Bun.write(bundle, result.outputs[0]);
const proc = Bun.spawn(
  [
    process.execPath,
    "build",
    bundle,
    "--compile",
    "--aot",
    "--aot-allow-code-from-disk",
    "--no-compile-runtime",
    "--outfile",
    NodePath.join(dir, "server.aot"),
  ],
  { stdout: "inherit", stderr: "inherit" },
);
process.exitCode = await proc.exited;
