import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { afterEach, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
    T3CODE_ANDROID_FORK_BUILD: process.env.T3CODE_ANDROID_FORK_BUILD,
    T3CODE_ANDROID_VERSION_CODE: process.env.T3CODE_ANDROID_VERSION_CODE,
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod"])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "com.t3tools.t3code"],
  ["production", "com.t3tools.t3code"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  // Copied thread links open this app only while app.t3.codes lists it.
  const host = new URL(DEFAULT_HOSTED_APP_URL).host;
  expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
  expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
    `${config.ios?.appleTeamId}.${identifier}`,
  );
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host, pathPrefix: "/threads/" },
    { scheme: "https", host, path: "/pair" },
  ]);
  expect(assetLinks.map((link) => link.target.package_name)).toContain(identifier);
});


it("preserves the signed fork package, pairing scheme and microphone permission", async () => {
  vi.stubEnv("T3CODE_ANDROID_FORK_BUILD", "1");
  vi.stubEnv("T3CODE_ANDROID_VERSION_CODE", "1006");
  const config = await loadConfig("production");
  expect(config.scheme).toBe("t3code");
  expect(config.android?.package).toBe("com.ttv20.t3code.rtl");
  expect(config.android?.versionCode).toBe(1006);
  expect(config.android?.permissions).toContain("android.permission.RECORD_AUDIO");
  expect(config.android?.blockedPermissions).not.toContain("android.permission.CAMERA");
  expect(config.android?.blockedPermissions).not.toContain("android.permission.RECORD_AUDIO");
});
