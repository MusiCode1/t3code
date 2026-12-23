import { msg } from "gt-i18n";
import type { McpAppLoadFailure } from "./core.ts";

export const mcpAppLoadCopy = {
  asset: msg("Could not get the saved app."),
  disconnected: msg("The connection to the environment was lost."),
  denied: msg("Access to the saved app was denied."),
  proof: msg("The server did not provide proof for the saved app."),
  "access-cookie-failed": msg("Could not load the app document."),
  load: msg("Could not load the app document."),
  "load-timeout": msg("The app document did not load in time."),
  link: msg("Could not link the app document."),
  "link-timeout": msg("The app document did not connect in time."),
  "initialize-timeout": msg("The app did not finish starting."),
  navigated: msg("The app left its page and was stopped."),
  closed: msg("The app was closed."),
} satisfies Record<McpAppLoadFailure, string>;

export const mcpAppRetryLabel = msg("Try again");
export const mcpAppShowLabel = msg("Show app");
export const mcpAppEnableLabel = msg("Enable app actions");
export const mcpAppLoadingLabel = msg("Loading app…");

export const mcpAppActionLabel = (label: string, service: string) =>
  msg`${{ label }} for ${{ service }}`;
