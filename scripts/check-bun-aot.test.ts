import { describe, expect, it } from "vite-plus/test";
import { adapt } from "../.github/actions/bun-aot/bun-t3.mjs";
import { checkDefines, checkRawAssets } from "./check-bun-aot.ts";

describe("Bun server build", () => {
  it("only accepts complete, unique HostProcess adaptations", () => {
    const path = "/packages/shared/src/HostProcess.ts";
    const exec = "defaultValue: () => process.execPath,";
    const sea = "defaultValue: () => NodeSea.isSea(),";
    const adaptedExec = 'defaultValue: () => process.execPath.replace(/bun$/, "t3"),';
    const adaptedSea = "defaultValue: () => true,";
    const adapted = adapt(path, exec + sea);
    expect(adapted).toBe(adaptedExec + adaptedSea);
    expect(adapt(path, adapted)).toBe(adapted);
    expect(() => adapt(path, adaptedExec + sea)).toThrow(/Mixed/);
    expect(() => adapt(path, exec + adaptedSea)).toThrow(/Mixed/);
    expect(() => adapt(path, adaptedExec)).toThrow(/Unexpected/);
    expect(() => adapt(path, exec + sea + sea)).toThrow(/Unexpected/);
    expect(() => adapt(path, adapted + exec)).toThrow(/Unexpected/);
  });

  it("requires the Bun PTY loader and its import together exactly once", () => {
    const path = "/apps/server/src/terminal/NodePtyAdapter.ts";
    const source = 'requireForNodePty("node-pty") as typeof import("node-pty")';
    const adapted = adapt(path, source);
    expect(adapt(path, adapted)).toBe(adapted);
    const [prefix, loader] = adapted.split("\n");
    expect(() => adapt(path, loader!)).toThrow(/PTY import/);
    expect(() => adapt(path, prefix + "\n" + adapted)).toThrow(/PTY import/);
    expect(() => adapt(path, prefix + "\n" + source)).toThrow(/PTY import/);
  });

  it("checks define names and values without exposing their contents", () => {
    const shared = { channel: '"nightly"' };
    const bun = { ...shared, __T3_BUN_AOT__: "true" };
    checkDefines(shared, bun);
    expect(() => checkDefines(shared, shared)).toThrow(/flag/);
    expect(() => checkDefines({ ...shared, upstream: "1" }, bun)).toThrow(/upstream/);
    expect(() => checkDefines(shared, { ...bun, channel: '"dev"' })).toThrow(/channel/);
    expect(() => checkDefines(shared, { ...bun, extra: "1" })).toThrow(/extra/);
  });

  it("checks literal asset calls against the embedded map and ignores comments", () => {
    const assets = { "a.raw.mjs": "ok" };
    expect(checkRawAssets("a.ts", '// rawAsset("gone")\nrawAsset(\n`a.raw.mjs`)', assets)).toBe(1);
    expect(() => checkRawAssets("a.ts", 'rawAsset("a.raw.mjs")', {})).toThrow(/missing bundled/);
    expect(() => checkRawAssets("a.ts", "rawAsset(path)", assets)).toThrow(/literal/);
    expect(() =>
      checkRawAssets(
        "a.ts",
        'import { rawAsset as load } from "./rawAsset.ts"; load("gone")',
        assets,
      ),
    ).toThrow(/missing bundled/);
    expect(() => checkRawAssets("a.ts", 'assets.rawAsset("gone")', assets)).toThrow(
      /missing bundled/,
    );
  });
});
