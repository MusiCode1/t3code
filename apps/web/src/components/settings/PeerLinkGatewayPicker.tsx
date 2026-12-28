import {
  peerLinkGatewayHelp,
  peerLinkGatewayLabels,
  peerLinkGatewayUnsupported,
} from "@t3tools/client-runtime/peer-link-gateway";
import { PeerLinkGateway } from "@t3tools/contracts/peerLink";
import { T, useMessages } from "gt-react";
import { useId } from "react";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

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
  const m = useMessages();
  const id = useId();
  return (
    <div className="space-y-1.5">
      <span id={id} className="block text-xs font-medium">
        <T>Connection method</T>
      </span>
      <Select
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          if (next === "direct" || next === "cloudflare-access") onChange(next);
        }}
      >
        <SelectTrigger aria-labelledby={id}>
          <SelectValue>{m(peerLinkGatewayLabels[value])}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {PeerLinkGateway.literals.map((gateway) => (
            <SelectItem key={gateway} value={gateway} disabled={gateway !== "direct" && !supported}>
              {m(peerLinkGatewayLabels[gateway])}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      {!supported || value === "cloudflare-access" ? (
        <p className="text-xs text-muted-foreground">
          {m(supported ? peerLinkGatewayHelp : peerLinkGatewayUnsupported)}
        </p>
      ) : null}
    </div>
  );
}
