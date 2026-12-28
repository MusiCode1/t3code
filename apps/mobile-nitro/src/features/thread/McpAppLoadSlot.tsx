import { mcpAppLoadServiceName } from "@t3tools/client-runtime/mcp-app-load/core";
import { mcpAppLoadingLabel } from "@t3tools/client-runtime/mcp-app-load/copy";
import type { ComponentProps } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { useTheme } from "../../ui/theme.ts";
import { WebView } from "../../ui/WebView.tsx";
import { McpAppLoadNotice } from "./McpAppLoadNotice.tsx";
import type { useMcpAppLoadAttempt } from "./useMcpAppLoadAttempt.ts";

export function McpAppLoadSlot(props: {
  readonly load: ReturnType<typeof useMcpAppLoadAttempt>;
  readonly fullscreen: boolean;
  readonly frame: ComponentProps<typeof View>["layout"];
  readonly attach: NonNullable<ComponentProps<typeof WebView>["onAttach"]>;
}) {
  const { load, fullscreen, attach } = props;
  const { app, attempt, source, retry, enableActions, stop, shellLoaded, receive } = load;
  const { id: documentId, failure } = attempt;
  const m = useMessages();
  const { frame } = props;
  const theme = useTheme();
  const service = mcpAppLoadServiceName(app.server, app.tool);
  if (failure !== null) {
    return <McpAppLoadNotice service={service} failure={failure} onAction={retry} />;
  }
  if (source === null) {
    return (
      <Text fontSize={14} color={theme.muted}>
        {m(mcpAppLoadingLabel)}
      </Text>
    );
  }

  const framed = app.prefersBorder === true && !fullscreen;
  return (
    <>
      {attempt.initialized && !attempt.actionsEnabled ? (
        <McpAppLoadNotice service={service} onAction={enableActions} />
      ) : null}
      <View
        layout={framed ? { ...frame, overflow: "hidden", borderWidth: 1 } : frame}
        style={framed ? { borderColor: theme.border, cornerRadius: 8 } : undefined}
      >
        <WebView
          key={documentId}
          source={source}
          allowedURLs={["about:blank"]}
          layout={{ flex: 1 }}
          nested={!fullscreen}
          onAttach={attach}
          onTerminate={() => stop("load")}
          onLoadEnd={shellLoaded}
          onLoadError={() => stop("load")}
          onMessage={receive}
        />
        {attempt.initialized ? null : (
          <View
            layout={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <ActivityIndicator />
          </View>
        )}
      </View>
    </>
  );
}
