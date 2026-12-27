import { useAuth } from "@clerk/expo";
import { StackActions, useNavigation } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useState, type ComponentType } from "react";
import { View } from "react-native";

import { ListRow } from "../../components/ui/ListRow";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import type { GatewayAuth } from "../../connection/gateway/GatewayAuth";
import { gatewayAuth } from "../../lib/gateway";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { workspaceHasColumns } from "../layout/workspace/workspace-selection-store";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { leaveSettingsPage, openSettings } from "../settings/settings-navigation";
import { CloudEnvironmentRows } from "./CloudEnvironmentRows";
import { ConnectionMethodPicker, type ConnectionMethod } from "./ConnectionMethodPicker";
import { GatewayConnectionForm } from "./GatewayConnectionForm";
import { splitEnvironmentSections } from "./environmentSections";
import { parsePairingUrl } from "./pairing";

export interface PairingFormProps {
  readonly title: string;
  readonly routePairingUrl: string;
  readonly routeFor: EnvironmentId | undefined;
  readonly linkedLabel: string | undefined;
  readonly hostInput: string;
  readonly codeInput: string;
  readonly onChangeHost: (value: string) => void;
  readonly onChangeCode: (value: string) => void;
  readonly onChooseGateway: (gateway: GatewayAuth) => void;
  readonly onChooseMethod: (() => void) | undefined;
  readonly onSuccess: () => void;
}

export function ConnectionMethodFlow({
  PairingForm,
  startWithPairing,
  routePairingUrl,
  routeFor,
  linked,
}: {
  readonly PairingForm: ComponentType<PairingFormProps>;
  readonly startWithPairing: boolean;
  readonly routePairingUrl: string;
  readonly routeFor: EnvironmentId | undefined;
  readonly linked: { readonly label: string; readonly host: string | null } | null;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { connectionPairingUrl } = useRemoteConnections();
  const [initialPairing] = useState(() => parsePairingUrl(routePairingUrl || connectionPairingUrl));
  const [hostInput, setHostInput] = useState(linked?.host ?? initialPairing.host);
  const [codeInput, setCodeInput] = useState(initialPairing.code);
  const gateways = gatewayAuth.available();
  const cloudConfigured = hasCloudPublicConfig();
  const canChoose = gateways.length > 0 || cloudConfigured;
  const [selection, setSelection] = useState<ConnectionMethod | null>(
    startWithPairing ? "pairing" : null,
  );
  const method = selection ?? (canChoose ? null : "pairing");
  const title = linked ? gt`Connect to ${{ environment: linked.label }}` : gt`Add environment`;
  const onChooseMethod = canChoose ? () => setSelection(null) : undefined;

  const onSuccess = (signedIn: boolean) => {
    if (signedIn && !routeFor) {
      openSettings(navigation, "SettingsEnvironments");
    } else if (!navigation.canGoBack()) {
      navigation.dispatch(StackActions.replace("Home"));
    } else {
      leaveSettingsPage(navigation, workspaceHasColumns(), "SettingsEnvironments");
    }
  };

  if (method === null) {
    return (
      <ConnectionMethodPicker
        title={title}
        gateways={gateways}
        cloudConfigured={cloudConfigured}
        onChoose={setSelection}
      />
    );
  }
  if (method === "cloud") {
    return (
      <SettingsScreen title="T3 Connect">
        <ScrollView className="flex-1" contentContainerClassName="gap-4 px-4 pb-8">
          <T3ConnectSection />
          {onChooseMethod ? (
            <ListRow label={gt`Change connection method`} onPress={onChooseMethod} />
          ) : null}
        </ScrollView>
      </SettingsScreen>
    );
  }
  if (method !== "pairing") {
    return (
      <GatewayConnectionForm
        gateway={method}
        hostInput={hostInput}
        onChangeHost={setHostInput}
        routeFor={routeFor}
        onChooseMethod={onChooseMethod ?? (() => setSelection("pairing"))}
        onSuccess={() => onSuccess(true)}
      />
    );
  }
  return (
    <PairingForm
      title={title}
      routePairingUrl={routePairingUrl}
      routeFor={routeFor}
      linkedLabel={linked?.label}
      hostInput={hostInput}
      codeInput={codeInput}
      onChangeHost={setHostInput}
      onChangeCode={setCodeInput}
      onChooseGateway={setSelection}
      onChooseMethod={onChooseMethod}
      onSuccess={() => onSuccess(false)}
    />
  );
}

function T3ConnectSection() {
  const gt = useGT();
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const navigation = useNavigation();
  const { connectedEnvironments, onSetEnvironmentEnabled, onRemoveEnvironmentPress } =
    useRemoteConnections();
  const { connectedCloudEnvironments } = splitEnvironmentSections({
    connectedEnvironments,
    cloudEnvironments: null,
  });

  return (
    <View collapsable={false} className="gap-2">
      {isSignedIn ? (
        <CloudEnvironmentRows
          connectedCloudEnvironments={connectedCloudEnvironments}
          onSetEnvironmentEnabled={onSetEnvironmentEnabled}
          onRemoveEnvironment={onRemoveEnvironmentPress}
          showHeader={false}
        />
      ) : (
        <ListRow
          label={gt`Sign in to ${{ product: "T3 Connect" }}`}
          description={gt`Reach your machines from anywhere, no network setup.`}
          disabled={!isLoaded}
          onPress={() => navigation.navigate("SettingsAuth")}
        />
      )}
    </View>
  );
}
