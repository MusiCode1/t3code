// fork(mcp-app-load): The link records the action gate before each liveness probe.
import {
  MCP_APP_LOAD_TIMEOUT_MS,
  type McpAppLoadFailure,
} from "@t3tools/client-runtime/mcp-app-load/core";
import { MCP_APP_DOCUMENT_MESSAGE, MCP_APP_DOCUMENT_TIMEOUT_MS } from "@t3tools/shared/mcpApp";

const MAX_UNCONFIRMED_MESSAGES = 256;

export function attachMcpAppDocumentLink(
  frame: HTMLIFrameElement,
  proof: string,
  deliver: (data: unknown, actionsAllowed: boolean) => void,
  onStop: (reason: McpAppLoadFailure) => void,
  options?: { readonly readOnly: boolean; readonly onLinked: () => void },
) {
  let port: MessagePort | undefined;
  let disposed = false;
  let loaded = false;
  let actionsAllowed = options?.readOnly !== true;
  let handshakeTimeout = setTimeout(() => stop("load-timeout"), MCP_APP_LOAD_TIMEOUT_MS);
  let nextProbe = 0;
  const unconfirmed = new Map<
    number,
    { readonly data: unknown; readonly actionsAllowed: boolean }
  >();

  const dispose = () => {
    disposed = true;
    clearTimeout(handshakeTimeout);
    window.removeEventListener("message", receive);
    frame.removeEventListener("load", onLoad);
    if (port !== undefined) {
      port.onmessage = null;
      port.close();
      port = undefined;
    }
    unconfirmed.clear();
  };
  const stop = (reason: McpAppLoadFailure) => {
    dispose();
    onStop(reason);
  };
  const receive = (event: MessageEvent) => {
    if (disposed || event.source === null || event.source !== frame.contentWindow) return;
    if (port === undefined) {
      const candidate = event.ports[0];
      if (
        event.data?.t3 !== MCP_APP_DOCUMENT_MESSAGE ||
        event.data?.proof !== proof ||
        event.ports.length !== 1 ||
        candidate === undefined
      ) {
        for (const transferred of event.ports) transferred.close();
        stop("link");
        return;
      }
      clearTimeout(handshakeTimeout);
      port = candidate;
      options?.onLinked();
      port.onmessage = (reply: MessageEvent) => {
        if (disposed) return;
        if (reply.data?.closed === true) {
          stop("navigated");
          return;
        }
        const probe: unknown = reply.data?.alive;
        if (typeof probe !== "number") return;
        const pending = unconfirmed.get(probe);
        if (pending === undefined) return;
        unconfirmed.delete(probe);
        deliver(pending.data, pending.actionsAllowed);
      };
      return;
    }
    if (unconfirmed.size >= MAX_UNCONFIRMED_MESSAGES) return;
    unconfirmed.set(nextProbe, { data: event.data, actionsAllowed });
    port.postMessage({ alive: nextProbe++ });
  };
  const onLoad = () => {
    if (disposed) return;
    if (loaded) {
      stop(port === undefined ? "link" : "navigated");
    } else if (port === undefined) {
      // The bootstrap message and iframe load can arrive in either order.
      clearTimeout(handshakeTimeout);
      handshakeTimeout = setTimeout(() => stop("link-timeout"), MCP_APP_DOCUMENT_TIMEOUT_MS);
    }
    loaded = true;
  };

  window.addEventListener("message", receive);
  frame.addEventListener("load", onLoad);
  return {
    dispose,
    enableActions: () => {
      actionsAllowed = true;
    },
    post: (message: unknown) => {
      port?.postMessage({ message, origin: window.location.origin });
    },
  };
}
