// fork(gateway-auth): Keep gateway detection and certificate enrollment with the pairing adapter.
import { gatewaySignInRequired } from "@t3tools/gateway-auth-react-native/messages";
import { useMessages } from "gt-react-native";
import { useState } from "react";

import { ListRow } from "../../components/ui/ListRow";
import { secureOrigin, type GatewayAuth } from "../../connection/gateway/GatewayAuth";
import { probeGatewayForPairing } from "../../lib/gateway";
import { GatewayClientCertificateActions } from "./GatewayClientCertificateActions";
import { pairingServerUrl } from "./pairing";

export function useGatewayPairing() {
  const [suggestion, setSuggestion] = useState<GatewayAuth | null>(null);
  return {
    suggestion,
    clearSuggestion: () => setSuggestion(null),
    async connect<Outcome>(
      pairingUrl: string,
      mounted: { readonly current: boolean },
      pairDirectly: () => Promise<Outcome>,
      onPaired: (result: Outcome) => void,
    ) {
      const gateway = await probeGatewayForPairing(pairingUrl);
      if (!mounted.current) return;
      if (gateway) {
        setSuggestion(gateway);
        return;
      }
      const result = await pairDirectly();
      if (mounted.current) onPaired(result);
    },
  };
}

function certificateOrigin(host: string) {
  try {
    return secureOrigin(pairingServerUrl(host.trim()).href);
  } catch {
    return null;
  }
}

export function GatewayPairingActions({
  host,
  connecting,
  suggestion,
  onChooseGateway,
  onCertificateChange,
}: {
  readonly host: string;
  readonly connecting: boolean;
  readonly suggestion: GatewayAuth | null;
  readonly onChooseGateway: (gateway: GatewayAuth) => void;
  readonly onCertificateChange: () => void;
}) {
  const resolve = useMessages();
  return (
    <>
      {suggestion ? (
        <ListRow
          label={resolve(suggestion.messages.title)}
          description={resolve(gatewaySignInRequired)}
          onPress={() => onChooseGateway(suggestion)}
        />
      ) : null}
      <GatewayClientCertificateActions
        origin={certificateOrigin(host)}
        disabled={connecting}
        onChange={onCertificateChange}
      />
    </>
  );
}
