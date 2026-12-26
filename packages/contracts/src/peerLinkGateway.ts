import * as Schema from "effect/Schema";

export const PeerLinkGateway = Schema.Literals(["direct", "cloudflare-access"]);
export type PeerLinkGateway = typeof PeerLinkGateway.Type;

export const PeerLinkGatewaySelection = {
  gateway: Schema.optionalKey(PeerLinkGateway),
};
