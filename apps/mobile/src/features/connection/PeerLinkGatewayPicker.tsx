import {
  peerLinkGatewayHelp,
  peerLinkGatewayLabels,
  peerLinkGatewayUnsupported,
} from "@t3tools/client-runtime/peer-link-gateway";
import { PeerLinkGateway } from "@t3tools/contracts/peerLink";
import { useGT, useMessages } from "gt-react-native";

import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { SettingsSection } from "../settings/components/SettingsSection";

export function PeerLinkGatewayPicker({
  value,
  supported,
  disabled,
  onChange,
}: {
  readonly value: PeerLinkGateway;
  readonly supported: boolean;
  readonly disabled: boolean;
  readonly onChange: (value: PeerLinkGateway) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <SettingsSection
      title={gt`Connection method`}
      footer={
        !supported || value === "cloudflare-access"
          ? m(supported ? peerLinkGatewayHelp : peerLinkGatewayUnsupported)
          : undefined
      }
    >
      {PeerLinkGateway.literals.map((gateway, index) => (
        <ListChoiceRow
          key={gateway}
          label={m(peerLinkGatewayLabels[gateway])}
          separated={index > 0}
          selected={value === gateway}
          disabled={disabled || (gateway !== "direct" && !supported)}
          onPress={() => onChange(gateway)}
        />
      ))}
    </SettingsSection>
  );
}
