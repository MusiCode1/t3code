import { useAtomValue } from "@effect/atom-react";
import { ANOTHER_ADDRESS } from "@t3tools/client-runtime/link-request";
import { peerLinkGatewayLabels } from "@t3tools/client-runtime/peer-link-gateway";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { peerLinkEnvironment } from "../../state/peerLinks";
import { Button } from "../ui/button";
import type { LinkEnvironmentDialog } from "./LinkedEnvironmentsSettings";

export function useLinkedGatewayActions(
  environmentId: EnvironmentId,
  link: PeerLinkSummary,
  LinkDialog: typeof LinkEnvironmentDialog,
) {
  const gt = useGT();
  const m = useMessages();
  const canLink = useAtomValue(peerLinkEnvironment.link.permissionAtom(environmentId));
  const [renewing, setRenewing] = useState(false);
  const canRenew = canLink && link.gateway === "cloudflare-access";
  return {
    label: link.gateway ? ` · ${m(peerLinkGatewayLabels[link.gateway])}` : null,
    canRenew,
    action:
      canRenew && link.urls[0] !== undefined ? (
        <>
          <Button size="xs" variant="outline" onClick={() => setRenewing(true)}>
            {gt`Link again`}
          </Button>
          {renewing ? (
            <LinkDialog
              environmentId={environmentId}
              open
              onOpenChange={setRenewing}
              prefill={{
                choice: ANOTHER_ADDRESS,
                address: link.urls[0],
                expected: { environmentId: link.environmentId, label: link.label },
                access: link.access,
                gateway: link.gateway,
              }}
            />
          ) : null}
        </>
      ) : null,
  };
}
