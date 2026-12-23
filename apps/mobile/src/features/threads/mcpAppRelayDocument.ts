// fork(mcp-app-load): Keep the relay's load stages and request gate shared.
import { makeMcpAppRelayDocument } from "@t3tools/client-runtime/mcp-app-load/relay";

export function mcpAppRelayDocument(
  src: string,
  allow: string,
  secret: string,
  proof: string,
  readOnly = false,
) {
  return makeMcpAppRelayDocument(src, allow, secret, proof, readOnly, "react-native");
}
