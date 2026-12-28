import type { PeerLinkGateway } from "@t3tools/contracts/peerLink";
import { linkDestination } from "@t3tools/client-runtime/link-request";
import { useGT } from "gt-react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { PeerLinkGatewayPicker } from "../connection/PeerLinkGatewayPicker";

export function LinkRequestGatewayPanel({
  value,
  supported,
  disabled,
  needsAddress,
  address,
  sourceLabel,
  onChange,
}: {
  readonly value: PeerLinkGateway;
  readonly supported: boolean;
  readonly disabled: boolean;
  readonly needsAddress: boolean;
  readonly address: string;
  readonly sourceLabel: string | undefined;
  readonly onChange: (value: PeerLinkGateway) => void;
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
        <Text className="font-sans text-xs text-foreground-muted">
          {gt`Link from ${{ environment: sourceLabel }}`}
        </Text>
      ) : null}
      {gatewaySelected && !needsAddress ? (
        <Text selectable className="font-sans text-xs text-foreground-muted">
          {linkDestination(address)}
        </Text>
      ) : null}
    </>
  );
}
