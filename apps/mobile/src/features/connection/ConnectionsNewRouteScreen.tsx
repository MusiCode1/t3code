import { useAtomValue } from "@effect/atom-react";
import { useIsFocused, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentId } from "@t3tools/contracts";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as Haptics from "expo-haptics";
import { T, useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Linking, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { FrostedCutout } from "../../components/ui/FrostedCutout";
import { ListRow } from "../../components/ui/ListRow";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import type { GatewayAuth } from "../../connection/gateway/GatewayAuth";
import { gatewayAuth } from "../../lib/gateway";
import { cn } from "../../lib/cn";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { ConnectionInputRow } from "./ConnectionInputRow";
import { ConnectionMethodFlow, type PairingFormProps } from "./ConnectionMethodFlow";
import {
  autoConnectReport,
  devAutoConnectAttemptAtom,
  pairingLinksAllowed,
} from "./devAutoConnect";
import { linkedEnvironmentPrefillAtom } from "./linkedEnvironmentPrefill";
import { buildPairingUrl, extractPairingUrlFromQrPayload, parsePairingUrl } from "./pairing";

type ConnectionsNewRouteParams = {
  readonly mode?: string;
  readonly pairingUrl?: string;
  readonly autoConnect?: string;
  readonly routeFor?: EnvironmentId;
  /** A linked machine this app chose to pair with; its details come from app state, never the link. */
  readonly linked?: string;
};

export function ConnectionsNewRouteScreen({
  route,
}: StaticScreenProps<ConnectionsNewRouteParams | undefined>) {
  const params = route.params ?? {};
  const requestedPairingUrl = typeof params.pairingUrl === "string" ? params.pairingUrl.trim() : "";
  // Store builds can open the form from a link without prefilling an untrusted destination.
  const routePairingUrl = pairingLinksAllowed() ? requestedPairingUrl : "";
  const known = useAtomValue(linkedEnvironmentPrefillAtom);
  const linked = known !== null && known.environmentId === params.linked ? known : null;
  const routeFor = params.routeFor ?? linked?.environmentId;
  return (
    <ConnectionMethodFlow
      key={JSON.stringify([routePairingUrl, routeFor, linked?.environmentId, params.mode])}
      PairingForm={PairingForm}
      startWithPairing={requestedPairingUrl !== "" || params.mode === "pairing"}
      routePairingUrl={routePairingUrl}
      routeFor={routeFor}
      linked={linked}
    />
  );
}

function PairingForm({
  title,
  routePairingUrl,
  routeFor,
  linkedLabel,
  hostInput,
  codeInput,
  onChangeHost,
  onChangeCode,
  onChooseGateway,
  onChooseMethod,
  onSuccess,
}: PairingFormProps) {
  const gt = useGT();
  const resolve = useMessages();
  const { onChangeConnectionPairingUrl, onConnectPress } = useRemoteConnections();
  const insets = useSafeAreaInsets();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [suggestedGateway, setSuggestedGateway] = useState<GatewayAuth | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // The user's own edit or submit dismisses the dev auto-connect report.
  const [ownAttempt, setOwnAttempt] = useState(false);
  const autoConnect = autoConnectReport(
    useAtomValue(devAutoConnectAttemptAtom),
    routePairingUrl,
    ownAttempt,
  );
  const connecting = isSubmitting || autoConnect.connecting;
  const pairingConnectionError = submitError ?? autoConnect.error;
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const screenFocused = useIsFocused();
  const navigation = useNavigation();
  const mountedRef = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records unmount so a pairing that settles after this form is gone does not update or navigate
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [scannerLocked, setScannerLocked] = useState(false);
  // A good scan parks the camera so it can't re-read the code over later edits.
  const [scanComplete, setScanComplete] = useState(false);

  const headerIconColor = useUniwindTheme()["--color-icon"];

  const connectDisabled = connecting || !hostInput.trim() || !codeInput.trim();

  const clearError = () => {
    setSubmitError(null);
    setSuggestedGateway(null);
    setOwnAttempt(true);
  };

  const handleHostChange = (value: string) => {
    const pairing = parsePairingUrl(value);
    if (pairing.code) {
      onChangeHost(pairing.host);
      onChangeCode(pairing.code);
    } else {
      onChangeHost(value);
    }
    clearError();
  };

  const handleCodeChange = (value: string) => {
    onChangeCode(value);
    clearError();
  };

  const handleScanPress = async () => {
    const permission = await requestCameraPermission();
    if (permission.granted) {
      setScanComplete(false);
      return;
    }
    if (permission.canAskAgain) return;
    Dialog.alert(
      gt`Camera access needed`,
      gt`Camera access was denied for this app. Open Settings to enable it.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        { text: gt`Open Settings`, onPress: () => void Linking.openSettings() },
      ],
    );
  };

  const handleQrScan = ({ data }: { readonly data: string }) => {
    if (scannerLocked) {
      return;
    }

    setScannerLocked(true);

    try {
      const pairingUrl = extractPairingUrlFromQrPayload(data);
      const { host, code } = parsePairingUrl(pairingUrl);
      onChangeHost(host);
      onChangeCode(code);
      onChangeConnectionPairingUrl(pairingUrl);
      clearError();
      setScanComplete(true);
      setScannerLocked(false);
    } catch (error) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      Dialog.alert(
        gt`Invalid QR code`,
        error instanceof Error
          ? (errorDisplayMessage(error, resolve) ?? error.message)
          : gt`Scanned QR code was not recognized.`,
      );
      setTimeout(() => {
        setScannerLocked(false);
      }, 600);
    }
  };

  const handleSubmit = async () => {
    if (connectDisabled) return;
    const pairingUrl = buildPairingUrl(hostInput, codeInput);
    clearError();
    setIsSubmitting(true);
    onChangeConnectionPairingUrl(pairingUrl);
    const connect = async () => {
      const gateway = await gatewayAuth.probe(pairingUrl);
      if (!mountedRef.current) return;
      if (gateway) {
        setSuggestedGateway(gateway);
        return;
      }
      const result = await onConnectPress(pairingUrl, routeFor);
      if (!mountedRef.current) return;
      setSubmitError(result.error);
      if (!navigation.isFocused()) return;
      void Haptics.notificationAsync(
        result.ok
          ? Haptics.NotificationFeedbackType.Success
          : Haptics.NotificationFeedbackType.Error,
      );
      if (result.ok) onSuccess();
    };
    await connect()
      .catch(() => {
        if (mountedRef.current) setSubmitError(gt`Failed to pair with the environment.`);
      })
      .finally(() => {
        if (mountedRef.current) setIsSubmitting(false);
      });
  };

  return (
    <SettingsScreen
      title={title}
      actions={[
        {
          accessibilityLabel: connecting
            ? gt({ context: "connection status" })`Connecting`
            : gt`Add environment`,
          loading: connecting,
          icon: "checkmark",
          tintColor: headerIconColor,
          disabled: connectDisabled,
          onPress: () => {
            void handleSubmit();
          },
        },
      ]}
    >
      <ScrollView
        nestedScrollEnabled
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 4,
          paddingBottom: Math.max(insets.bottom, 18) + 18,
        }}
      >
        <View collapsable={false} className="gap-6.5">
          <PairingScanCard
            cameraActive={cameraPermission?.granted === true && screenFocused && !scanComplete}
            onScan={handleQrScan}
            onScanPress={() => {
              void handleScanPress();
            }}
          />

          <View collapsable={false} className="gap-2">
            <Text className="px-4 text-sm font-t3-medium text-foreground-muted">
              <T>Or enter it</T>
            </Text>
            <View
              collapsable={false}
              className={cn(
                "overflow-hidden rounded-[26px] border-continuous border bg-grouped-card",
                pairingConnectionError ? "border-danger-foreground" : "border-transparent",
              )}
            >
              <ConnectionInputRow
                label={gt`Address`}
                keyboardType="url"
                placeholder="192.168.1.100:3773"
                value={hostInput}
                onChangeText={handleHostChange}
              />
              <View className="ml-4 border-t border-border-subtle" />
              <ConnectionInputRow
                label={gt({ context: "pairing code field" })`Code`}
                placeholder={gt`Pairing code`}
                returnKeyType="go"
                value={codeInput}
                onChangeText={handleCodeChange}
                onSubmitEditing={() => {
                  if (!connectDisabled) void handleSubmit();
                }}
              />
            </View>
            <Text
              accessibilityLiveRegion="polite"
              className={cn(
                "px-4 text-sm leading-normal",
                pairingConnectionError ? "text-danger-foreground" : "text-foreground-muted",
              )}
            >
              {pairingConnectionError ??
                (linkedLabel
                  ? gt`Create a pairing code on ${{ environment: linkedLabel }}, in its Settings → Sharing & access or with \`t3 auth pairing create\`, and enter it here.`
                  : gt`For machines on your local network or tailnet. The machine keeps its own provider credentials.`)}
            </Text>
          </View>

          {suggestedGateway ? (
            <ListRow
              label={resolve(suggestedGateway.messages.title)}
              description={gt`This address requires gateway sign-in.`}
              onPress={() => onChooseGateway(suggestedGateway)}
            />
          ) : null}
          {onChooseMethod ? (
            <ListRow
              label={gt`Change connection method`}
              disabled={connecting}
              onPress={onChooseMethod}
            />
          ) : null}
        </View>
      </ScrollView>
    </SettingsScreen>
  );
}

const SCAN_CARD_HEIGHT = 250;
const SCAN_RETICLE_SIZE = 150;
const SCAN_RETICLE_TOP = 36;
const SCAN_RETICLE_RADIUS = 28;

function PairingScanCard(props: {
  readonly cameraActive: boolean;
  readonly onScan: (result: { readonly data: string }) => void;
  readonly onScanPress: () => void;
}) {
  const gt = useGT();
  const light = useAppearancePreferences().themeAppearance === "light";
  return (
    <Pressable
      accessibilityRole={props.cameraActive ? undefined : "button"}
      accessibilityLabel={props.cameraActive ? undefined : gt`Scan QR code`}
      disabled={props.cameraActive}
      onPress={props.onScanPress}
      className={cn(
        "overflow-hidden rounded-[26px] border-continuous",
        light ? "bg-white" : "bg-black",
      )}
      style={{ height: SCAN_CARD_HEIGHT }}
    >
      <Svg accessibilityElementsHidden height="100%" style={StyleSheet.absoluteFill} width="100%">
        <Defs>
          <RadialGradient id="pairing-scan-backdrop" cx="50%" cy="50%" r="50%">
            <Stop offset="0%" stopColor={light ? "#f4f4f5" : "#2e2e2e"} />
            <Stop offset="100%" stopColor={light ? "#d9d9dc" : "#0e0e0e"} />
          </RadialGradient>
        </Defs>
        <Rect fill="url(#pairing-scan-backdrop)" height="100%" width="100%" />
      </Svg>

      {props.cameraActive ? (
        <>
          <CameraView
            active
            barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            onBarcodeScanned={props.onScan}
            style={StyleSheet.absoluteFill}
          />
          <FrostedCutout
            cutoutTop={SCAN_RETICLE_TOP}
            cutoutWidth={SCAN_RETICLE_SIZE}
            cutoutHeight={SCAN_RETICLE_SIZE}
            cutoutRadius={SCAN_RETICLE_RADIUS}
            appearance={light ? "light" : "dark"}
          />
        </>
      ) : null}

      <View
        pointerEvents="none"
        className="absolute inset-x-0 items-center gap-3.5"
        style={{ top: SCAN_RETICLE_TOP }}
      >
        <View
          className={cn(
            "items-center justify-center gap-2 border-continuous border-[3px]",
            light ? "border-black/70" : "border-white/80",
          )}
          style={{
            borderRadius: SCAN_RETICLE_RADIUS,
            height: SCAN_RETICLE_SIZE,
            width: SCAN_RETICLE_SIZE,
          }}
        >
          {props.cameraActive ? null : (
            <>
              <SymbolView
                name="qrcode.viewfinder"
                size={44}
                tintColorClassName={light ? "accent-black/60" : "accent-white/70"}
                type="monochrome"
                weight="light"
              />
              <Text
                className={cn("font-t3-medium text-sm", light ? "text-black/70" : "text-white/80")}
              >
                <T>Tap to scan</T>
              </Text>
            </>
          )}
        </View>
        <Text className={cn("text-center text-sm", light ? "text-black/70" : "text-white/80")}>
          {gt`Scan the code from ${{ command: "t3 pair" }} or desktop Connections settings`}
        </Text>
      </View>
    </Pressable>
  );
}
