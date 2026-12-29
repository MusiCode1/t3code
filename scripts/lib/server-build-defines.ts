// oxlint-disable effecttsgo/node-builtin-import -- Both build tools load this configuration synchronously before the server runtime exists.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import packageJson from "../../apps/server/package.json" with { type: "json" };
import { loadRepoEnv } from "./public-config.ts";
import { resolveTaggedSourceVersion } from "./tagged-source-version.ts";

const root = NodePath.resolve(import.meta.dirname, "../..");
const sourceDir = NodePath.join(root, "apps/server/src");
// Vitest also loads this config. Walking src here makes every cached test task
// depend on unrelated files. Read the embedded assets only when packing the CLI.
const readServerAssets = () =>
  Object.fromEntries(
    NodeFS.globSync("**/*.raw.{html,js,mjs,cjs}", { cwd: sourceDir })
      .sort()
      .map((file) => [
        file.replaceAll("\\", "/"),
        NodeFS.readFileSync(NodePath.join(sourceDir, file), "utf8"),
      ]),
  );

const repoEnv = loadRepoEnv();
// The desktop packager passes APP_VERSION; it can equal the manifest at a commit tagged otherwise.
export const buildVersion =
  process.env.APP_VERSION?.trim() || resolveTaggedSourceVersion(root, packageJson.version);
const cliBuildChannel = /^[^-+]+-(?:nightly|preview)\./.test(buildVersion) ? "nightly" : "latest";
// Official release workflows set the telemetry channel; local builds and forks use "dev".
const TELEMETRY_CHANNELS = ["stable", "nightly", "preview", "dev"];
const telemetryChannel = process.env.T3CODE_TELEMETRY_CHANNEL?.trim() || "dev";
if (!TELEMETRY_CHANNELS.includes(telemetryChannel)) {
  throw new Error(
    `T3CODE_TELEMETRY_CHANNEL must be one of ${TELEMETRY_CHANNELS.join(", ")}, got "${telemetryChannel}".`,
  );
}

export const serverBuildDefines = {
  get __T3CODE_SERVER_ASSETS__() {
    return JSON.stringify(readServerAssets());
  },
  get __T3CODE_PI_MCP_EXTENSION__() {
    return JSON.stringify(
      NodeFS.readFileSync(
        new URL("../../packages/provider-pi/src/server/mcpExtension.ts", import.meta.url),
        "utf8",
      ),
    );
  },
  __T3CODE_BUILD_CHANNEL__: JSON.stringify(cliBuildChannel),
  __T3CODE_TELEMETRY_CHANNEL__: JSON.stringify(telemetryChannel),
  __T3CODE_BUILD_RELAY_URL__: JSON.stringify(repoEnv.T3CODE_RELAY_URL?.trim() ?? ""),
  __T3CODE_BUILD_CLERK_PUBLISHABLE_KEY__: JSON.stringify(
    repoEnv.T3CODE_CLERK_PUBLISHABLE_KEY?.trim() ?? "",
  ),
  __T3CODE_BUILD_CLERK_CLI_OAUTH_CLIENT_ID__: JSON.stringify(
    repoEnv.T3CODE_CLERK_CLI_OAUTH_CLIENT_ID?.trim() ?? "",
  ),
  __T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES_URL__: JSON.stringify(
    repoEnv.T3CODE_RELAY_CLIENT_OTLP_TRACES_URL?.trim() ?? "",
  ),
  __T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES_DATASET__: JSON.stringify(
    repoEnv.T3CODE_RELAY_CLIENT_OTLP_TRACES_DATASET?.trim() ?? "",
  ),
  __T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES_TOKEN__: JSON.stringify(
    repoEnv.T3CODE_RELAY_CLIENT_OTLP_TRACES_TOKEN?.trim() ?? "",
  ),
};
