import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import { useGT } from "gt-react-native";
import { useState } from "react";

import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { useAtomCommand } from "../../state/use-atom-command";

export function GatewayPeerLinkActions({
  environmentId,
  link,
}: {
  readonly environmentId: EnvironmentId;
  readonly link: PeerLinkSummary;
}) {
  const gt = useGT();
  const canUnlink = useAtomValue(peerLinkEnvironment.unlink.permissionAtom(environmentId));
  const [busy, setBusy] = useState(false);
  const unlink = useAtomCommand(peerLinkEnvironment.unlink, { label: "unlink environment" });
  if (!canUnlink) return null;
  const forget = async () => {
    setBusy(true);
    const result = await unlink({ environmentId, input: { environmentId: link.environmentId } });
    setBusy(false);
    if (result._tag === "Failure") {
      Dialog.alert(gt`Could not forget the linked environment`);
    } else if (result.value.removed && result.value.endedThere !== true) {
      Dialog.alert(
        gt`${{ label: link.label }} did not answer`,
        gt`Revoke "T3 Code · …" in ${{ label: link.label }}'s Sharing & access to end the session there too.`,
      );
    }
  };

  return (
    <Button
      label={gt`Forget`}
      tone="danger"
      size="compact"
      disabled={busy}
      onPress={() => {
        void Dialog.confirm({
          title: gt`Forget ${{ label: link.label }}?`,
          message: gt`Agents on the linking server will lose access to this environment.`,
          confirmText: gt`Forget`,
          destructive: true,
          onConfirm: () => void forget(),
        });
      }}
    />
  );
}
