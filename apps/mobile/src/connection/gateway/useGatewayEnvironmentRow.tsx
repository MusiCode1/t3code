import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { Button } from "../../components/ui/Button";

import type { ConnectedEnvironmentSummary } from "../../state/remote-runtime-types";
import { environmentSession } from "../../state/session";
import { useAccessReconnect } from "../useAccessReconnect";
import { preparedGatewayUrl } from "./environment";

export function useGatewayEnvironmentRow(
  environment: ConnectedEnvironmentSummary,
  entry: Parameters<typeof useAccessReconnect>[0],
  enabled: boolean,
  onReconnect: (environmentId: EnvironmentId) => void,
) {
  const connectedUrl = useAtomValue(
    environmentSession.preparedConnectionValueAtom(environment.environmentId),
    preparedGatewayUrl,
  );
  const gateway = useAccessReconnect(
    entry,
    environment.connectionState === "connected",
    connectedUrl,
    enabled && (environment.connectionError !== null || environment.connectionState === "error"),
  );
  return {
    displayUrl: gateway?.url ?? (environment.isRelayManaged ? "" : environment.displayUrl),
    reconnectBadge:
      enabled && gateway?.required === true ? (
        <GatewayReconnectBadge reconnect={() => onReconnect(environment.environmentId)} />
      ) : null,
  };
}

function GatewayReconnectBadge({ reconnect }: { readonly reconnect: () => void }) {
  const gt = useGT();
  return (
    <View className="items-start px-4 pb-3">
      <Button label={gt`Reconnect environment`} tone="secondary" onPress={reconnect} />
    </View>
  );
}
