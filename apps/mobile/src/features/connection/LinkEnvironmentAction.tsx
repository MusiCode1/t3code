import { useAtomValue } from "@effect/atom-react";
import {
  linkRequestFailureMessage,
  offersLinkedEnvironments,
} from "@t3tools/client-runtime/link-request";
import { peerLinkGatewayCode } from "@t3tools/client-runtime/peer-link-gateway";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PeerLinkGateway } from "@t3tools/contracts/peerLink";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { ScrollView } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { Sheet } from "../../components/ui/Sheet";
import { useEnvironmentServerConfig } from "../../state/entities";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { LINK_ACCESS_CHOICES } from "../threads/LinkRequestCard";
import { ConnectionInputRow } from "./ConnectionInputRow";
import { PeerLinkGatewayPicker } from "./PeerLinkGatewayPicker";

export function LinkEnvironmentAction(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const config = useEnvironmentServerConfig(props.environmentId);
  const canLink = useAtomValue(peerLinkEnvironment.link.permissionAtom(props.environmentId));
  if (!canLink || !offersLinkedEnvironments(config)) return null;
  return (
    <>
      <Button label={gt`Link an environment`} onPress={() => setOpen(true)} fullWidth />
      {open ? (
        <LinkEnvironmentSheet
          {...props}
          gatewaySupported={config?.environment.capabilities.peerLinkGateway === true}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

function LinkEnvironmentSheet({
  environmentId,
  environmentLabel,
  gatewaySupported,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly gatewaySupported: boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [url, setUrl] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [access, setAccess] = useState<AuthMcpClientAccess>("approval-required");
  const [gateway, setGateway] = useState<PeerLinkGateway>("direct");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const link = useAtomCommand(peerLinkEnvironment.link, {
    label: "link environment",
    reportFailure: false,
    reportDefect: false,
  });
  const ready =
    url.trim() !== "" && pairingCode.trim() !== "" && (gateway === "direct" || gatewaySupported);
  const submit = async () => {
    if (!ready || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const result = await link({
      environmentId,
      input: {
        url: url.trim(),
        access,
        pairingCode: pairingCode.trim(),
        ...(gateway === "direct" ? {} : { gateway }),
      },
    });
    inFlight.current = false;
    setBusy(false);
    if (result._tag === "Success") onClose();
    else setError(linkRequestFailureMessage(squashAtomCommandFailure(result), m));
  };

  return (
    <Sheet
      title={gt`Link from ${{ environment: environmentLabel }}`}
      onClose={onClose}
      dismissDisabled={busy}
    >
      <ScrollView
        className="flex-1 bg-sheet-solid"
        contentContainerClassName="gap-5 p-5"
        keyboardShouldPersistTaps="handled"
        contentInsetAdjustmentBehavior="automatic"
      >
        <PeerLinkGatewayPicker
          value={gateway}
          supported={gatewaySupported}
          disabled={busy}
          onChange={(value) => {
            setGateway(value);
            setPairingCode("");
            setError(null);
          }}
        />
        <SettingsSection
          footer={gateway === "cloudflare-access" ? m(peerLinkGatewayCode) : undefined}
        >
          <ConnectionInputRow
            label={gt`Address`}
            placeholder="https://example.com"
            value={url}
            keyboardType="url"
            editable={!busy}
            onChangeText={(address) => {
              setUrl(address);
              setPairingCode("");
              setError(null);
            }}
          />
          <ConnectionInputRow
            label={gt`Pairing code`}
            placeholder={gt`Paste the code`}
            value={pairingCode}
            editable={!busy}
            secureTextEntry
            onChangeText={setPairingCode}
          />
        </SettingsSection>
        <SettingsSection title={gt`What agents here may do there`}>
          {LINK_ACCESS_CHOICES.map((choice, index) => (
            <ListChoiceRow
              key={choice.access}
              label={m(choice.label)}
              description={m(choice.description)}
              separated={index > 0}
              selected={access === choice.access}
              disabled={busy}
              onPress={() => setAccess(choice.access)}
            />
          ))}
        </SettingsSection>
        {error === null ? null : <AppText accessibilityRole="alert">{error}</AppText>}
        <Button
          label={busy ? gt`Linking…` : gt({ context: "verb, confirms linking the machine" })`Link`}
          disabled={busy || !ready}
          onPress={() => void submit()}
          tone="primary"
          fullWidth
        />
      </ScrollView>
    </Sheet>
  );
}
