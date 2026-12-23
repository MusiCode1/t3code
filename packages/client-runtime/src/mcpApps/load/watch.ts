// oxlint-disable effecttsgo/global-timers -- Each attached document owns its timers.
import {
  MCP_APP_INITIALIZE_TIMEOUT_MS,
  MCP_APP_LOAD_TIMEOUT_MS,
  type McpAppLoadFailure,
} from "./core";

export function watchMcpAppInitialization(onTimeout: (reason: McpAppLoadFailure) => void) {
  // A native view can fail before the relay script or any load callback runs.
  let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(
    () => onTimeout("load-timeout"),
    MCP_APP_LOAD_TIMEOUT_MS * 2,
  );
  return {
    linked() {
      clearTimeout(timer);
      timer = setTimeout(() => onTimeout("initialize-timeout"), MCP_APP_INITIALIZE_TIMEOUT_MS);
    },
    dispose() {
      clearTimeout(timer);
    },
  };
}

export function traceMcpAppLoad(
  stage: "asset-issued" | "shell-loaded" | "loaded" | "linked" | "initialized" | McpAppLoadFailure,
) {
  // Android diagnostics intentionally contain only a fixed event name.
  console.debug("[t3-mcp-app-load]", stage);
}
