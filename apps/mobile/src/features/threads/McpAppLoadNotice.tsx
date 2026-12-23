import {
  mcpAppActionLabel,
  mcpAppEnableLabel,
  mcpAppLoadCopy,
  mcpAppRetryLabel,
  mcpAppShowLabel,
} from "@t3tools/client-runtime/mcp-app-load/copy";
import type { McpAppLoadFailure } from "@t3tools/client-runtime/mcp-app-load/core";
import { useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";

export function McpAppLoadNotice(props: {
  readonly service: string;
  readonly failure?: McpAppLoadFailure;
  readonly onAction: () => void;
}) {
  const m = useMessages();
  const action = m(
    props.failure === undefined
      ? mcpAppEnableLabel
      : props.failure === "closed"
        ? mcpAppShowLabel
        : mcpAppRetryLabel,
  );
  return (
    <View className="mb-2 gap-1 self-stretch rounded-lg border border-border px-3 py-2">
      {props.failure === undefined ? null : (
        <AppText accessibilityLiveRegion="polite" className="text-sm text-foreground-muted">
          {props.service}
          {" · "}
          {m(mcpAppLoadCopy[props.failure])}
        </AppText>
      )}
      <View className="items-start">
        <Button
          tone="secondary"
          label={action}
          accessibilityLabel={m(mcpAppActionLabel(action, props.service))}
          onPress={props.onAction}
        />
      </View>
    </View>
  );
}
