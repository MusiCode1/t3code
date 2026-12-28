import { mcpAppLoadServiceName } from "@t3tools/client-runtime/mcp-app-load/core";
import { mcpAppLoadingLabel } from "@t3tools/client-runtime/mcp-app-load/copy";
import { useGT, useMessages } from "gt-react-native";
import { Platform, View } from "react-native";
import { WebView } from "react-native-webview";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { webViewDecelerationRate } from "../../lib/webViewDecelerationRate";
import { McpAppLoadNotice } from "./McpAppLoadNotice";
import type { useMcpAppLoadAttempt } from "./useMcpAppLoadAttempt";

export function McpAppLoadSlot(props: {
  readonly load: ReturnType<typeof useMcpAppLoadAttempt>;
  readonly fullscreen: boolean;
  readonly framedHeight: number;
  readonly marginBottom: number;
  readonly attach: (view: WebView<object> | null) => void | (() => void);
}) {
  const { load, fullscreen, attach } = props;
  const { app, attempt, source, retry, enableActions, stop, shellLoaded, receive } = load;
  const { id: documentId, failure, document: appDocument } = attempt;
  const m = useMessages();
  const { framedHeight, marginBottom } = props;
  const gt = useGT();
  const service = mcpAppLoadServiceName(app.server, app.tool);
  if (failure !== null) {
    return <McpAppLoadNotice service={service} failure={failure} onAction={retry} />;
  }
  if (source === null) {
    return (
      <Text accessibilityLiveRegion="polite" className="text-sm text-foreground-muted">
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
        style={fullscreen ? { flex: 1 } : { height: framedHeight, marginBottom }}
        className={framed ? "overflow-hidden rounded-lg border border-border" : undefined}
      >
        <WebView<object>
          key={documentId}
          ref={attach}
          onContentProcessDidTerminate={() => stop("load")}
          onRenderProcessGone={() => stop("load")}
          source={source}
          accessibilityLabel={gt`${{ server: app.server }} app`}
          style={{ flex: 1, backgroundColor: "transparent" }}
          nestedScrollEnabled
          decelerationRate={webViewDecelerationRate}
          originWhitelist={["*"]}
          // Android misreports nested frames as top-level; rely on iframe sandboxing there and gate navigation elsewhere.
          onShouldStartLoadWithRequest={(request) =>
            Platform.OS === "android" ||
            request.isTopFrame === false ||
            request.url === "about:blank"
          }
          setSupportMultipleWindows={false}
          onLoadEnd={shellLoaded}
          onError={() => stop("load")}
          onHttpError={({ nativeEvent }) => {
            if (nativeEvent.url !== appDocument?.url) return;
            stop(
              nativeEvent.statusCode === 401 || nativeEvent.statusCode === 403 ? "denied" : "load",
            );
          }}
          onMessage={(event) => receive(event.nativeEvent.data)}
        />
        {attempt.initialized ? null : (
          <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
            <AppActivityIndicator />
          </View>
        )}
      </View>
    </>
  );
}
