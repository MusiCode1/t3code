import { useClientCertificateControls } from "@t3tools/gateway-auth-react-native/client-certificate-controls";
import { Platform, View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";

// fork(gateway-auth): Use the app's buttons for the package's Android enrollment actions.
export function GatewayClientCertificateActions(props: {
  readonly origin: string | null;
  readonly className?: string;
  readonly disabled?: boolean;
  readonly onChange?: () => void;
}) {
  if (Platform.OS !== "android" || props.origin === null) return null;
  return <CertificateActions key={props.origin} {...props} origin={props.origin} />;
}

function CertificateActions({
  origin,
  className,
  disabled,
  onChange,
}: {
  readonly origin: string;
  readonly className?: string;
  readonly disabled?: boolean;
  readonly onChange?: () => void;
}) {
  const controls = useClientCertificateControls(origin, onChange);
  if (controls === null) return null;

  return (
    <View className={cn("items-start gap-2", className)}>
      <Button
        label={controls.chooseLabel}
        tone="secondary"
        disabled={disabled || controls.busy}
        onPress={controls.choose}
      />
      {controls.removeLabel ? (
        <Button
          label={controls.removeLabel}
          tone="secondary"
          disabled={disabled || controls.busy}
          onPress={controls.remove}
        />
      ) : null}
      {controls.status ? (
        <AppText accessibilityLiveRegion="polite" className="text-sm text-foreground-muted">
          {controls.status}
        </AppText>
      ) : null}
    </View>
  );
}
