import type { PeerLinkGateway } from "@t3tools/contracts/peerLink";
import { msg } from "gt-i18n";

import type { LinkRequestTarget } from "./linkRequest.ts";

// fork(peer-link-gateway): use the same explicit choices in web and mobile peer approvals.
export const peerLinkGatewayLabels = {
  direct: msg("Direct connection"),
  "cloudflare-access": msg("Cloudflare Access"),
} satisfies Record<PeerLinkGateway, string>;

export const peerLinkGatewayHelp = msg(
  "The linking server must have a Cloudflare Access service credential for this HTTPS origin.",
);
export const peerLinkGatewayUnsupported = msg(
  "Update the linking server to use Cloudflare Access.",
);

export const peerLinkGatewayCode = msg(
  "Create a link pairing code in Sharing & access on the destination at the same access level.",
);

export const peerLinkGatewayAddress = (urls: ReadonlyArray<string>): string =>
  urls.find((url) => URL.parse(url)?.protocol === "https:") ?? "";

export function peerLinkGatewayField(gateway: PeerLinkGateway | undefined) {
  return gateway === undefined ? {} : { gateway };
}

export function linkRequestGatewayTarget(
  target: LinkRequestTarget,
  address: string,
  gateway: PeerLinkGateway,
) {
  const gatewaySelected = gateway === "cloudflare-access";
  const machine = target.kind === "machine" ? target : null;
  const knownGatewayAddress = machine === null ? "" : peerLinkGatewayAddress(machine.urls);
  const needsAddress =
    target.kind === "address" ||
    (machine !== null &&
      (gatewaySelected ? knownGatewayAddress === "" : machine.urls.length === 0));
  const gatewayAddress = needsAddress ? address : knownGatewayAddress;
  return {
    gatewaySelected,
    needsAddress,
    gatewayAddress,
    useExisting: !gatewaySelected && machine?.linked === true,
    linkTarget:
      gatewaySelected && machine !== null
        ? { ...machine, urls: [gatewayAddress] }
        : machine !== null && machine.urls.length > 0
          ? machine
          : { url: address },
  };
}

export function manualPeerLinkGatewayTarget(
  machineUrls: ReadonlyArray<string> | undefined,
  address: string,
  gateway: PeerLinkGateway,
) {
  const gatewaySelected = gateway === "cloudflare-access";
  return {
    gatewaySelected,
    mintNeedsAddress: gatewaySelected
      ? !machineUrls?.some((url) => URL.parse(url)?.origin === URL.parse(address)?.origin)
      : machineUrls === undefined || machineUrls.length === 0,
    includesMachineIdentity: gatewaySelected || (machineUrls?.length ?? 0) > 0,
  };
}
