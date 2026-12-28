// fork(mcp-app-load): The link records the action gate before each liveness probe.
import type { McpAppLoadFailure } from "@t3tools/client-runtime/mcp-app-load/core";
import { MCP_APP_DOCUMENT_MESSAGE } from "@t3tools/shared/mcpApp";
import { watchMcpAppDocument } from "./mcpAppDocumentWatch";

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

  const dispose = () => {
    disposed = true;
    watch.dispose();
    window.removeEventListener("message", receive);
    frame.removeEventListener("load", onLoad);
    if (port !== undefined) {
      port.onmessage = null;
      port.close();
      port = undefined;
    }
  };
  const stop = (reason: McpAppLoadFailure) => {
    dispose();
    onStop(reason);
  };
  const watch = watchMcpAppDocument(stop);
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
      watch.clearHandshakeTimeout();
      port = candidate;
      options?.onLinked();
      port.onmessage = (reply: MessageEvent) => {
        if (disposed) return;
        if (reply.data?.closed === true) {
          stop("navigated");
          return;
        }
        const pending = watch.confirm(reply.data?.alive);
        if (pending === undefined) return;
        deliver(pending.data, pending.actionsAllowed);
      };
      return;
    }
    const probe = watch.probe(event.data, actionsAllowed);
    if (probe !== undefined) port.postMessage({ alive: probe });
  };
  const onLoad = () => {
    if (disposed) return;
    if (loaded) {
      stop(port === undefined ? "link" : "navigated");
    } else if (port === undefined) {
      // The bootstrap message and iframe load can arrive in either order.
      watch.loadedBeforeProof();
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
