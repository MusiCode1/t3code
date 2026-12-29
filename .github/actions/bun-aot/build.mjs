import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { bunDefines, t3Plugin } from "./bun-t3.mjs";

if (Bun.version !== "1.5.0") throw Error("Expected Bun 1.5.0");
const root = await NodeFSP.realpath(".");
const dir = NodePath.join(root, "node_modules/.t3-bun-aot");
await NodeFSP.mkdir(dir, { recursive: true });

const bundle = NodePath.join(dir, "server.mjs");
const { plugin, verify } = t3Plugin(root);
const result = await Bun.build({
  entrypoints: [NodePath.join(root, "apps/server/src/bin.ts")],
  target: "bun",
  define: bunDefines(),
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
