import {
  MCP_APP_LOAD_TIMEOUT_MS,
  type McpAppLoadFailure,
} from "@t3tools/client-runtime/mcp-app-load/core";
import { MCP_APP_DOCUMENT_TIMEOUT_MS } from "@t3tools/shared/mcpApp";

const MAX_UNCONFIRMED_MESSAGES = 256;

export function watchMcpAppDocument(onTimeout: (reason: McpAppLoadFailure) => void) {
  let handshakeTimeout = setTimeout(() => onTimeout("load-timeout"), MCP_APP_LOAD_TIMEOUT_MS);
  let nextProbe = 0;
  const pending = new Map<number, { readonly data: unknown; readonly actionsAllowed: boolean }>();

  const clearHandshakeTimeout = () => clearTimeout(handshakeTimeout);
  return {
    clearHandshakeTimeout,
    loadedBeforeProof() {
      clearHandshakeTimeout();
      handshakeTimeout = setTimeout(() => onTimeout("link-timeout"), MCP_APP_DOCUMENT_TIMEOUT_MS);
    },
    probe(data: unknown, actionsAllowed: boolean) {
      if (pending.size >= MAX_UNCONFIRMED_MESSAGES) return undefined;
      const id = nextProbe++;
      pending.set(id, { data, actionsAllowed });
      return id;
    },
    confirm(id: unknown) {
      if (typeof id !== "number") return undefined;
      const message = pending.get(id);
      if (message !== undefined) pending.delete(id);
      return message;
    },
    dispose() {
      clearHandshakeTimeout();
      pending.clear();
    },
  };
}
