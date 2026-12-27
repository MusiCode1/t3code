// fork(mcp-app-load): Keep the relay's load stages and request gate shared.
import { MCP_APP_DOCUMENT_MESSAGE, MCP_APP_DOCUMENT_TIMEOUT_MS } from "@t3tools/shared/mcpApp";
import { makeMcpAppRelayDocument } from "@t3tools/client-runtime/mcp-app-load/relay";

export function mcpAppRelayDocument(
  src: string,
  allow: string,
  secret: string,
  proof: string,
  readOnly = false,
) {
  return makeMcpAppRelayDocument(src, allow, secret, proof, readOnly, "nitro");
}
