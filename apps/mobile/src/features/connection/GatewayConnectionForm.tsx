import type { EnvironmentId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListRow } from "../../components/ui/ListRow";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { secureOrigin, type GatewayAuth } from "../../connection/gateway/GatewayAuth";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { ConnectionInputRow } from "./ConnectionInputRow";
import { buildPairingUrl } from "./pairing";

export function GatewayConnectionForm({
  gateway,
  hostInput,
  onChangeHost,
  routeFor,
  onChooseMethod,
  onSuccess,
}: {
  readonly gateway: GatewayAuth;
  readonly hostInput: string;
  readonly onChangeHost: (value: string) => void;
  readonly routeFor: EnvironmentId | undefined;
  readonly onChooseMethod: () => void;
  readonly onSuccess: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { onConnectPress } = useRemoteConnections();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [accessCode, setAccessCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const disabled = isSubmitting || hostInput.trim() === "";

  const submit = async () => {
    if (disabled) return;
    const address = hostInput.trim();
    const url = address.includes("://") ? address : `https://${address}`;
    const origin = /^https:\/\//i.test(url) ? secureOrigin(url) : null;
    if (origin === null || !gateway.supports(origin)) {
      setError(gt`Enter a valid HTTPS address to sign in through the gateway.`);
      return;
    }

    setIsSubmitting(true);
    setError(null);
    const signIn = async () =>
      gateway.signIn(
        origin,
        (code) => {
          setAccessCode(code);
          return new Promise<boolean>((resolveApproval) => {
            Dialog.alert(
              resolve(gateway.messages.title),
              gt`Only approve the request if the browser shows this code: ${{ code }}`,
              [
                { text: gt`Cancel`, style: "cancel", onPress: () => resolveApproval(false) },
                { text: gt`Continue`, onPress: () => resolveApproval(true) },
              ],
              { cancelable: false },
            );
          });
        },
        async (publicOrigin, credential) => {
          const outcome = await onConnectPress(buildPairingUrl(publicOrigin, credential), routeFor);
          if (!outcome.ok) throw new Error("Gateway pairing was refused");
          return outcome;
        },
      );
    const result = await signIn().catch(() => {
      setError(resolve(gateway.messages.error));
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return null;
    });
    setAccessCode(null);
    setIsSubmitting(false);
    if (result?.ok) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      onSuccess();
    }
  };

  return (
    <SettingsScreen
      title={resolve(gateway.messages.title)}
      actions={[
        {
          accessibilityLabel: isSubmitting
            ? gt({ context: "connection status" })`Connecting`
            : resolve(gateway.messages.title),
          icon: "checkmark",
          loading: isSubmitting,
          disabled,
          onPress: () => void submit(),
        },
      ]}
    >
      <ScreenScrollView className="flex-1" contentContainerClassName="gap-4 px-4 pb-8">
        <View className="overflow-hidden rounded-[26px] border-continuous bg-grouped-card">
          <ConnectionInputRow
            label={gt`Address`}
            keyboardType="url"
            placeholder="https://example.com"
            value={hostInput}
            editable={!isSubmitting}
            returnKeyType="go"
            onChangeText={(value) => {
              onChangeHost(value);
              setError(null);
            }}
            onSubmitEditing={() => void submit()}
          />
        </View>
        {accessCode ? <AppText>{resolve(gateway.messages.code(accessCode))}</AppText> : null}
        {error ? (
          <AppText accessibilityLiveRegion="polite" className="px-4 text-sm text-danger-foreground">
            {error}
          </AppText>
        ) : null}
        <ListRow
          label={gt`Change connection method`}
          disabled={isSubmitting}
          onPress={onChooseMethod}
        />
      </ScreenScrollView>
    </SettingsScreen>
  );
}
