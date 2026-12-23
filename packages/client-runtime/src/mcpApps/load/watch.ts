// oxlint-disable effecttsgo/global-timers -- Each attached document owns its timers.
import {
  MCP_APP_INITIALIZE_TIMEOUT_MS,
  MCP_APP_LOAD_TIMEOUT_MS,
  type McpAppLoadFailure,
} from "./core.ts";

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
  stage:
    | "asset-issued"
    | "access-cookie-pending"
    | "access-cookie-ready"
    | "access-cookie-failed"
    | "shell-loaded"
    | "loaded"
    | "linked"
    | "initialized"
    | McpAppLoadFailure,
) {
  // oxlint-disable-next-line effecttsgo/global-console -- Android Logcat captures this fixed diagnostic event outside the Effect runtime.
  console.debug("[t3-mcp-app-load]", stage);
}
