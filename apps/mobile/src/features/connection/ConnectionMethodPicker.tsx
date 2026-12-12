import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { ListRow } from "../../components/ui/ListRow";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import type { GatewayAuth } from "../../connection/gateway/GatewayAuth";
import { SettingsScreen } from "../settings/components/SettingsScreen";

export type ConnectionMethod = "pairing" | "cloud" | GatewayAuth;

export function ConnectionMethodPicker({
  title,
  gateways,
  cloudConfigured,
  onChoose,
}: {
  readonly title: string;
  readonly gateways: ReadonlyArray<GatewayAuth>;
  readonly cloudConfigured: boolean;
  readonly onChoose: (method: ConnectionMethod) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  return (
    <SettingsScreen title={title}>
      <ScreenScrollView className="flex-1" contentContainerClassName="px-4 pb-8">
        <View className="overflow-hidden rounded-[26px] border-continuous">
          {gateways.map((gateway) => (
            <ListRow
              key={gateway.id}
              label={resolve(gateway.messages.title)}
              onPress={() => onChoose(gateway)}
            />
          ))}
          <ListRow label={gt`Pairing code or QR code`} onPress={() => onChoose("pairing")} />
          {cloudConfigured ? (
            <ListRow label="T3 Connect" onPress={() => onChoose("cloud")} />
          ) : null}
        </View>
      </ScreenScrollView>
    </SettingsScreen>
  );
}
