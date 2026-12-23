import {
  mcpAppEnableLabel,
  mcpAppLoadCopy,
  mcpAppRetryLabel,
  mcpAppShowLabel,
} from "@t3tools/client-runtime/mcp-app-load/copy";
import type { McpAppLoadFailure } from "@t3tools/client-runtime/mcp-app-load/core";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";

export function McpAppLoadNotice(props: {
  readonly service: string;
  readonly failure?: McpAppLoadFailure;
  readonly onAction: () => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  return (
    <View
      layout={{
        gap: 4,
        padding: 8,
        marginBottom: 8,
        marginLeft: 16,
        marginRight: 16,
        borderWidth: 1,
      }}
      style={{ cornerRadius: 8, borderColor: theme.border }}
    >
      {props.failure === undefined ? null : (
        <Text fontSize={14} color={theme.muted}>
          {props.service}
          {" · "}
          {m(mcpAppLoadCopy[props.failure])}
        </Text>
      )}
      <Button
        label={m(
          props.failure === undefined
            ? mcpAppEnableLabel
            : props.failure === "closed"
              ? mcpAppShowLabel
              : mcpAppRetryLabel,
        )}
        onPress={props.onAction}
      />
    </View>
  );
}
