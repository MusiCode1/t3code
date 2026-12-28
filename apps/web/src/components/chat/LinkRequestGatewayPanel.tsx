import type { PeerLinkGateway } from "@t3tools/contracts/peerLink";
import { useGT } from "gt-react";
import type { ReactNode } from "react";
import { PeerLinkGatewayPicker } from "../settings/PeerLinkGatewayPicker";

export function LinkRequestGatewayPanel({
  value,
  supported,
  disabled,
  needsAddress,
  address,
  sourceLabel,
  onChange,
  renderAddress,
}: {
  readonly value: PeerLinkGateway;
  readonly supported: boolean;
  readonly disabled: boolean;
  readonly needsAddress: boolean;
  readonly address: string;
  readonly sourceLabel: string | undefined;
  readonly onChange: (value: PeerLinkGateway) => void;
  readonly renderAddress: (address: string) => ReactNode;
}) {
  const gt = useGT();
  const gatewaySelected = value === "cloudflare-access";
  return (
    <>
      <PeerLinkGatewayPicker
        value={value}
        supported={supported}
        disabled={disabled}
        onChange={onChange}
      />
      {gatewaySelected && sourceLabel !== undefined ? (
        <p className="text-xs text-muted-foreground">
          {gt`Link from ${{ environment: sourceLabel }}`}
        </p>
      ) : null}
      {gatewaySelected && !needsAddress ? renderAddress(address) : null}
    </>
  );
}
