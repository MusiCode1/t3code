// fork(mcp-app-load): Bind each saved card to a scoped, replaceable load attempt.
import { useNavigation } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import {
  type EnvironmentId,
  type ThreadId,
  type TurnItemId,
  CommandId,
  MessageId,
} from "@t3tools/contracts/baseSchemas";
import {
  makeMcpAppHost,
  McpAppHostRefusal,
  mcpAppStyleVariables,
  mcpResourceBytes,
  type McpAppCallToolResult,
  type McpAppHost,
  type McpAppHostContext,
} from "@t3tools/client-runtime/mcp-apps";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  mcpAppAllowAttribute,
  mcpAppFileName,
  mcpAppReferencesEqual,
  type McpAppReference,
} from "@t3tools/shared/mcpApp";
import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import Constants from "expo-constants";
import { type M, msg, T, useGT, Var, useMessages } from "gt-react-native";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";

import * as Dialog from "../../components/ui/Dialog";

import { readUiTranslator } from "../../state/ui-language";

import { AppText as Text } from "../../components/ui/AppText";
import { shareGeneratedAttachment } from "../../lib/attachmentDownload";
import { mobileHtmlRenderTheme } from "../../lib/htmlRenderTheme";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useStableCallback } from "../../lib/useStableCallback";
import { uuidv4 } from "../../lib/uuid";
import { webViewDecelerationRate } from "../../lib/webViewDecelerationRate";
import { useAssetUrlState } from "../../state/assets";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  resolveThreadLink,
  useEnvironmentPreviewTunnelOff,
  useThreadShell,
} from "../../state/entities";
import { mcpAppEnvironment } from "../../state/mcpApps";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { enqueueThreadOutboxMessage } from "../../state/thread-outbox";
import { useAtomCommand } from "../../state/use-atom-command";
import { loopbackUrlForDevice } from "../browser/browserTabs";
import { useOpenLocalPreview } from "../browser/useOpenLocalPreview";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import { MCP_APP_INLINE_MAX_HEIGHT, mcpAppInlineHeight } from "./mcpAppSizing";
import {
  mcpAppAssetOutcome,
  mcpAppLoadScopeKey,
  mcpAppLoadServiceName,
  newMcpAppLoadAttempt,
  replaceMcpAppLoadAttempt,
  updateMcpAppLoadAttempt,
} from "@t3tools/client-runtime/mcp-app-load/core";
import type { McpAppLoadFailure } from "@t3tools/client-runtime/mcp-app-load/core";
import { bindNativeMcpAppLoad } from "@t3tools/client-runtime/mcp-app-load/native";
import { traceMcpAppLoad } from "@t3tools/client-runtime/mcp-app-load/watch";
import {
  mcpAppReplayRevision,
  rememberMcpAppReplay,
} from "@t3tools/client-runtime/mcp-app-load/replay";
import { mcpAppLoadingLabel } from "@t3tools/client-runtime/mcp-app-load/copy";
import { McpAppLoadNotice } from "./McpAppLoadNotice";
import { useMcpAppRelaySource } from "./mcpAppRelaySource";

const ROW_BOTTOM_MARGIN = 8;

const commandFailure = (result: {
  readonly cause: Parameters<typeof squashAtomCommandFailure>[0]["cause"];
}) => {
  const uiT = readUiTranslator();

  const error = squashAtomCommandFailure(result);
  return new McpAppHostRefusal({
    message:
      error instanceof Error && error.message.trim() !== ""
        ? error.message
        : uiT("Request failed."),
  });
};

const confirm = (title: string, message: string, action: string, m: M) =>
  new Promise<boolean>((resolve) => {
    Dialog.alert(
      title,
      message,
      [
        { text: m(msg("Cancel")), style: "cancel", onPress: () => resolve(false) },
        { text: action, onPress: () => resolve(true) },
      ],
      // Android dismisses earlier alerts when showing another; decline dismissed requests to release their slots.
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });

const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;

// The feed omits tool input and output; the app needs both.
function storedToolCall(
  item: { readonly type: string; readonly input?: unknown; readonly output?: unknown } | null,
) {
  if (item?.type !== "dynamic_tool") return undefined;
  const output = item.output as { readonly result?: unknown } | undefined;
  return {
    arguments: item.input,
    result: output?.result as McpAppCallToolResult | undefined,
  };
}

/** WebViews reload when moved; tear down inline before opening fullscreen and recreate it on return. */
type ThreadMcpAppProps = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly conversationThreadId: ThreadId;
  readonly itemId: TurnItemId;
  readonly revision: string;
  readonly app: McpAppReference;
  readonly width: number;
  readonly displayMode?: "inline" | "fullscreen";
  readonly onExitFullscreen?: () => void;
  readonly height?: number;
  readonly replay?: boolean;
};

export function ThreadMcpApp(props: ThreadMcpAppProps) {
  const loadScope = mcpAppLoadScopeKey(props);
  return <ScopedMcpApp key={loadScope} {...props} loadScope={loadScope} />;
}

function ScopedMcpApp(props: ThreadMcpAppProps & { readonly loadScope: string }) {
  const m = useMessages();
  const gt = useGT();
  const [height, setHeight] = useState(MCP_APP_INLINE_MAX_HEIGHT);
  const [attempt, setAttempt] = useState(() =>
    newMcpAppLoadAttempt(
      uuidv4(),
      mcpAppReplayRevision(props.loadScope) ?? (props.replay === true ? props.revision : undefined),
      uuidv4(),
    ),
  );
  const { id: documentId, document: appDocument, failure, replayRevision, relaySecret } = attempt;
  const [app, setApp] = useState(props.app);
  if (!mcpAppReferencesEqual(app, props.app)) {
    setApp(props.app);
    setHeight(MCP_APP_INLINE_MAX_HEIGHT);
    setAttempt(newMcpAppLoadAttempt(uuidv4(), replayRevision, uuidv4()));
  }
  const fullscreen = props.displayMode === "fullscreen";
  const navigation = useNavigation();
  const openThread = useOpenLinkedThread();
  const openLocalPreview = useOpenLocalPreview();
  const previewTunnelOff = useEnvironmentPreviewTunnelOff(props.environmentId);
  const insets = useSafeAreaInsets();
  const [presentedFullscreen, setPresentedFullscreen] = useState(false);

  const { themeId, themeAppearance, themeVariables, systemColorsActive } =
    useAppearancePreferences();
  const theme = mobileHtmlRenderTheme({
    themeId,
    appearance: themeAppearance,
    variables: themeVariables,
    systemColors: systemColorsActive,
    platform: Platform.OS,
  });
  const resource = {
    _tag: "attachment" as const,
    attachmentId: app.attachmentId,
    fileName: mcpAppFileName(app),
    mimeType: "text/html",
    disposition: "inline" as const,
    renderIntent: "mcp-app" as const,
    mcpAppDocumentId: documentId,
  };
  const asset = useAssetUrlState(
    props.environmentId,
    appDocument === null && failure === null && !presentedFullscreen ? resource : null,
  );
  // fork(mcp-app-load): The Android relay waits for the selected route's cookie jar.
  const relay = useMcpAppRelaySource(
    props.environmentId,
    attempt,
    failure === null && !presentedFullscreen,
    mcpAppAllowAttribute(app.permissions),
    Platform.OS === "android",
  );
  const relayFailure = relay.failure;
  if (relayFailure !== null) {
    setAttempt(updateMcpAppLoadAttempt(attempt, documentId, relayFailure));
  } else if (appDocument === null && failure === null && !presentedFullscreen) {
    const outcome = mcpAppAssetOutcome(asset);
    if (outcome !== null) setAttempt(updateMcpAppLoadAttempt(attempt, documentId, outcome));
  }
  const cookie = relay.cookie;
  const assetReady = appDocument !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Asset issuance is separate from attaching the native relay.
  useEffect(() => {
    if (Platform.OS === "android" && assetReady) traceMcpAppLoad("asset-proof-ready");
  }, [assetReady]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Observes native cookie preparation without recording the URL.
  useEffect(() => {
    if (cookie === "pending") traceMcpAppLoad("access-cookie-pending");
    if (cookie === "access") traceMcpAppLoad("access-cookie-ready");
  }, [cookie]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reports only bounded diagnostic categories when URL issuance fails.
  useEffect(() => {
    if (
      Platform.OS === "android" &&
      failure !== null &&
      appDocument === null &&
      (failure === "asset" ||
        failure === "proof" ||
        failure === "disconnected" ||
        failure === "access-cookie-failed")
    ) {
      traceMcpAppLoad(failure);
    }
  }, [failure, appDocument]);
  const reopenDocument = () => {
    const revision = mcpAppReplayRevision(props.loadScope) ?? replayRevision;
    const next = newMcpAppLoadAttempt(uuidv4(), revision, uuidv4());
    setAttempt((current) => replaceMcpAppLoadAttempt(current, documentId, next, false));
  };
  const retry = () => {
    const revision = rememberMcpAppReplay(props.loadScope, replayRevision ?? props.revision);
    const next = newMcpAppLoadAttempt(uuidv4(), revision, uuidv4());
    setAttempt((current) => replaceMcpAppLoadAttempt(current, documentId, next, true));
  };
  const returnedFromFullscreen = useEffectEvent(() => {
    reopenDocument();
    setPresentedFullscreen(false);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Navigation focus is outside React; listen only while the app is presented full screen, and stop on unmount.
  useEffect(() => {
    if (!presentedFullscreen) return;
    return navigation.addListener("focus", () => returnedFromFullscreen());
  }, [navigation, presentedFullscreen]);

  const detailAtom = orchestrationEnvironment.turnItem({
    environmentId: props.environmentId,
    input: {
      threadId: props.threadId,
      itemId: props.itemId,
      revision: replayRevision ?? props.revision,
    },
  });
  const toolInfo = useEnvironmentQuery(
    attempt.actionsEnabled && failure === null && !presentedFullscreen
      ? mcpAppEnvironment.toolInfoQuery({
          environmentId: props.environmentId,
          input: { threadId: props.threadId, itemId: props.itemId, name: app.tool },
        })
      : null,
  );
  const toolDefinition = toolInfo.data?.tool;

  const callTool = useAtomCommand(mcpAppEnvironment.callTool, { reportFailure: false });
  const toolInfoCommand = useAtomCommand(mcpAppEnvironment.toolInfo, { reportFailure: false });
  const readResource = useAtomCommand(mcpAppEnvironment.readResource, { reportFailure: false });
  const updateModelContext = useAtomCommand(mcpAppEnvironment.updateModelContext, {
    reportFailure: false,
  });
  // Read current context per message without rebuilding the host and losing its session.
  const conversation = useThreadShell(
    scopeThreadRef(props.environmentId, props.conversationThreadId),
  );
  const awaitingUser =
    conversation?.hasPendingApprovals === true || conversation?.hasPendingUserInput === true;
  const live = {
    awaitingUser,
    theme,
    props,
    callTool,
    toolInfo: toolInfoCommand,
    readResource,
    updateModelContext,
    insets,
    toolDefinition,
    navigation,
    openThread,
    openLocalPreview,
    previewTunnelOff,
  };
  const latest = useRef(live);
  // The attached WebView owns its host; state lets the tool-call effect pair
  // a host only with an atom from a render after that host existed.
  const [host, setHost] = useState<McpAppHost | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resends host context to the MCP app host after commits that change theme, insets, tool or size
  useEffect(() => {
    const previous = latest.current;
    latest.current = live;
    // Building the context is not free, so resend only when one of its inputs changed.
    if (
      previous.theme !== live.theme ||
      previous.insets !== live.insets ||
      previous.toolDefinition !== live.toolDefinition ||
      previous.props.width !== live.props.width ||
      previous.props.height !== live.props.height ||
      previous.props.displayMode !== live.props.displayMode
    ) {
      host?.updateHostContext();
    }
  });
  // The host sends the call once the app initializes, so a stored item that
  // lands late still reaches it. A completed call can arrive under a new
  // revision, which is a new atom, so the host follows the current one.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes the MCP host to the current tool call
  useEffect(() => {
    if (host === null) return;
    return appAtomRegistry.subscribe(
      detailAtom,
      (result) => {
        const call = AsyncResult.isSuccess(result) ? storedToolCall(result.value.item) : undefined;
        if (call !== undefined) host.setToolCall(call);
      },
      { immediate: true },
    );
  }, [host, detailAtom]);
  const userActive = useRef(false);
  // Teardown completions check this so a replaced document's late callback is ignored.
  const currentHost = useRef<{
    readonly id: string;
    readonly host: McpAppHost;
    readonly bridge: ReturnType<typeof bindNativeMcpAppLoad>;
  } | null>(null);
  const stop = (reason: McpAppLoadFailure) => {
    const current = currentHost.current;
    if (current?.id === documentId) current.bridge.stop(reason);
  };

  // Each keyed WebView owns its document host and reads changing context through `latest`.
  const attachWebView = useStableCallback((view: WebView<object> | null) => {
    if (view === null) return;
    const post = (message: unknown) =>
      view.injectJavaScript(
        `window.__t3McpAppReceive&&window.__t3McpAppReceive(${JSON.stringify(message)});true;`,
      );
    const requireCurrentDocument = () => {
      if (currentHost.current?.host !== documentHost) {
        throw new McpAppHostRefusal({ message: "The app document was closed." });
      }
    };
    const scope = () => {
      const { environmentId, threadId, itemId } = latest.current.props;
      return { environmentId, input: { threadId, itemId } };
    };
    const hostContext = (): McpAppHostContext => {
      const current = latest.current;
      const isFullscreen = current.props.displayMode === "fullscreen";
      return {
        theme: current.theme.appearance,
        styles: { variables: mcpAppStyleVariables(current.theme.variables) },
        displayMode: isFullscreen ? "fullscreen" : "inline",
        availableDisplayModes: ["inline", "fullscreen"],
        containerDimensions: isFullscreen
          ? {
              width: current.props.width,
              height: current.props.height ?? MCP_APP_INLINE_MAX_HEIGHT,
            }
          : {
              // A framed row's border sits inside its width.
              width: Math.max(
                0,
                current.props.width - (current.props.app.prefersBorder === true ? 2 : 0),
              ),
              maxHeight: MCP_APP_INLINE_MAX_HEIGHT,
            },
        platform: "mobile",
        locale: Intl.DateTimeFormat().resolvedOptions().locale,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        userAgent: `t3-code/${Constants.expoConfig?.version ?? "0.0.0"}`,
        deviceCapabilities: { touch: true, hover: false },
        safeAreaInsets: isFullscreen
          ? { top: 0, right: current.insets.right, bottom: 0, left: current.insets.left }
          : { top: 0, right: 0, bottom: 0, left: 0 },
        ...(current.toolDefinition === undefined
          ? {}
          : { toolInfo: { tool: current.toolDefinition } }),
      };
    };
    const documentHost: McpAppHost = makeMcpAppHost({
      app,
      hostVersion: Constants.expoConfig?.version ?? "0.0.0",
      post: (message) => post({ message }),
      hostContext,
      callTool: async ({ name, arguments: args }) => {
        const { environmentId, input } = scope();
        const info = await latest.current.toolInfo({ environmentId, input: { ...input, name } });
        requireCurrentDocument();
        if (info._tag !== "Success") throw commandFailure(info);
        if (!info.value.callable)
          throw new McpAppHostRefusal({ message: gt`This app cannot call that tool.` });
        if (
          !info.value.readOnly &&
          !(await confirm(
            m(msg`Allow ${{ server: app.server }} to run ${{ tool: info.value.title ?? name }}?`),
            JSON.stringify(args, null, 2),
            m(msg({ context: "verb, confirm button" })`Allow`),
            m,
          ))
        ) {
          throw new McpAppHostRefusal({ message: gt`Declined by the user.` });
        }
        requireCurrentDocument();
        const result = await latest.current.callTool({
          environmentId,
          input: { ...input, name, arguments: args },
        });
        if (result._tag !== "Success") throw commandFailure(result);
        return result.value;
      },
      readResource: async ({ uri: resourceUri }) => {
        const { environmentId, input } = scope();
        const result = await latest.current.readResource({
          environmentId,
          input: { ...input, uri: resourceUri },
        });
        if (result._tag !== "Success") throw commandFailure(result);
        return result.value;
      },
      openLink: async (url) => {
        // WebViews cannot prove user activation; confirm links to prevent timer-driven navigation out of T3.
        if (
          !(await confirm(
            m(msg`Open a link from ${{ server: app.server }}?`),
            url,
            m(msg({ context: "verb, opens a link" })`Open`),
            m,
          ))
        ) {
          throw new McpAppHostRefusal({ message: "Declined by the user." });
        }
        requireCurrentDocument();
        const { environmentId, conversationThreadId } = latest.current.props;
        const link = parseThreadLinkHref(url);
        if (link !== null && (link.environmentId ?? environmentId) === environmentId) {
          const ref =
            resolveThreadLink((atom) => appAtomRegistry.get(atom), link, environmentId) ??
            scopeThreadRef(environmentId, link.threadId);
          latest.current.openThread({
            environmentId: String(ref.environmentId),
            threadId: String(ref.threadId),
          });
          return;
        }
        const loopback = latest.current.previewTunnelOff ? null : loopbackUrlForDevice(url);
        if (loopback !== null) {
          latest.current.openLocalPreview(
            { environmentId: String(environmentId), threadId: String(conversationThreadId) },
            loopback,
          );
          return;
        }
        if (!(await tryOpenExternalUrl(url, "mcp-app"))) {
          throw new McpAppHostRefusal({ message: gt`The link could not be opened.` });
        }
      },
      sendMessage: async (text) => {
        if (
          !(await confirm(
            m(msg`Send this message from ${{ server: app.server }}?`),
            text,
            m(msg({ context: "verb, sends the message" })`Send`),
            m,
          ))
        ) {
          throw new McpAppHostRefusal({ message: "Declined by the user." });
        }
        requireCurrentDocument();
        await enqueueThreadOutboxMessage({
          environmentId: latest.current.props.environmentId,
          threadId: latest.current.props.conversationThreadId,
          messageId: MessageId.make(uuidv4()),
          commandId: CommandId.make(uuidv4()),
          text,
          attachments: [],
          dispatchMode: "queue",
          createdAt: new Date().toISOString(),
        });
      },
      updateModelContext: async (context) => {
        const { environmentId, input } = scope();
        const result = await latest.current.updateModelContext({
          environmentId,
          input: {
            ...input,
            ...context,
            conversationThreadId: latest.current.props.conversationThreadId,
          },
        });
        if (result._tag !== "Success") throw commandFailure(result);
      },
      requestDisplayMode: async (mode) => {
        const current = latest.current.props;
        // receive dispatches synchronously; read activation before awaiting teardown.
        if (
          mode === "fullscreen" &&
          (!userActive.current ||
            latest.current.awaitingUser ||
            !latest.current.navigation.isFocused())
        ) {
          return current.displayMode ?? "inline";
        }
        if (mode === "fullscreen" && current.displayMode !== "fullscreen") {
          await documentHost.teardown();
          // A crash restart or reload during the wait already replaced this document.
          if (currentHost.current?.host !== documentHost) return "inline";
          // Approval arrival or navigation during the wait requires reloading inline.
          const navigation = latest.current.navigation;
          if (latest.current.awaitingUser || !navigation.isFocused()) {
            reopenDocument();
            return "inline";
          }
          setPresentedFullscreen(true);
          navigation.navigate("ThreadMcpApp", {
            environmentId: String(current.environmentId),
            threadId: String(current.threadId),
            conversationThreadId: String(current.conversationThreadId),
            itemId: String(current.itemId),
            revision: replayRevision ?? current.revision,
            replay: replayRevision !== undefined,
          });
          return "fullscreen";
        }
        if (mode === "inline" && current.displayMode === "fullscreen") {
          await documentHost.teardown();
          if (currentHost.current?.host === documentHost) current.onExitFullscreen?.();
          return "inline";
        }
        return current.displayMode ?? "inline";
      },
      downloadFile: async (files) => {
        const names = files.map((file) => file.name).join(", ");
        if (
          !(await confirm(
            m(msg`Save a file from ${{ server: app.server }}?`),
            names,
            m(msg({ context: "verb, confirm button" })`Save`),
            m,
          ))
        ) {
          throw new McpAppHostRefusal({ message: "Declined by the user." });
        }
        for (const file of files) {
          requireCurrentDocument();
          let bytes: Uint8Array | undefined;
          let mimeType = file.mimeType ?? "application/octet-stream";
          if (file._tag === "embedded") {
            bytes = file.bytes;
          } else {
            const { environmentId, input } = scope();
            const read = await latest.current.readResource({
              environmentId,
              input: { ...input, uri: file.uri },
            });
            if (read._tag !== "Success") throw commandFailure(read);
            const content = read.value.contents[0];
            bytes = mcpResourceBytes(content);
            const declared = (content as { readonly mimeType?: unknown } | undefined)?.mimeType;
            if (typeof declared === "string") mimeType = declared;
          }
          if (bytes === undefined)
            throw new McpAppHostRefusal({
              message: gt`${{ value0: file.name }} has no contents.`,
            });
          if (bytes.byteLength > MAX_DOWNLOAD_BYTES) {
            throw new McpAppHostRefusal({
              message: gt`${{ value0: file.name }} is too large to save.`,
            });
          }
          requireCurrentDocument();
          const shared = await shareGeneratedAttachment({
            bytes,
            attachment: { name: file.name, mimeType },
            signal: new AbortController().signal,
          });
          if (!shared)
            throw new McpAppHostRefusal({
              message: gt`Sharing is not available on this device.`,
            });
        }
      },
      onInitialized: () => {
        bridge.initialized();
        setAttempt((current) => updateMcpAppLoadAttempt(current, documentId, "initialized"));
      },
      onRequestTeardown: () => {
        const current = latest.current.props;
        void documentHost.teardown().then(() => {
          if (currentHost.current?.host !== documentHost) return;
          if (current.displayMode === "fullscreen") current.onExitFullscreen?.();
          else bridge.stop("closed");
        });
      },
      onSizeChanged: (size) => {
        if (latest.current.props.displayMode === "fullscreen") return;
        const nextHeight = mcpAppInlineHeight(size.height);
        if (nextHeight !== undefined) setHeight(nextHeight);
      },
    });
    const bridge = bindNativeMcpAppLoad({
      secret: relaySecret,
      readOnly: replayRevision !== undefined,
      host: documentHost,
      enableRelayActions: () => post({ enableActions: true }),
      setUserActive: (active) => {
        userActive.current = active;
      },
      onStop: (reason) => {
        if (currentHost.current?.host !== documentHost) return;
        currentHost.current = null;
        setAttempt((current) => updateMcpAppLoadAttempt(current, documentId, reason));
      },
      diagnostics: Platform.OS === "android",
    });
    setHost(documentHost);
    currentHost.current = { id: documentId, host: documentHost, bridge };
    return () => {
      if (currentHost.current?.host === documentHost) currentHost.current = null;
      // An unmount cannot wait: the request goes out before the view does.
      void documentHost.teardown();
      bridge.dispose();
      setHost((current) => (current === documentHost ? null : current));
    };
  });

  const service = mcpAppLoadServiceName(app.server, app.tool);
  const enableActions = () => {
    const current = currentHost.current;
    if (current?.id === documentId && current.bridge.enableActions()) {
      setAttempt((currentAttempt) => updateMcpAppLoadAttempt(currentAttempt, documentId, "enable"));
    }
  };

  // React Native draws the border inside the height, so a framed row adds it back.
  const framedHeight = app.prefersBorder === true ? height + 2 : height;

  if (presentedFullscreen) {
    return (
      <View
        style={{ height: framedHeight, marginBottom: ROW_BOTTOM_MARGIN }}
        className="items-center justify-center rounded-lg border border-border"
      >
        <Text className="text-sm text-foreground-muted">
          <T>
            The <Var>{app.server}</Var> app is open full screen
          </T>
        </Text>
      </View>
    );
  }

  if (failure !== null) {
    return <McpAppLoadNotice service={service} failure={failure} onAction={retry} />;
  }
  if (relay.source === null) {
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
        style={fullscreen ? { flex: 1 } : { height: framedHeight, marginBottom: ROW_BOTTOM_MARGIN }}
        className={framed ? "overflow-hidden rounded-lg border border-border" : undefined}
      >
        <WebView<object>
          key={documentId}
          ref={attachWebView}
          onContentProcessDidTerminate={() => stop("load")}
          onRenderProcessGone={() => stop("load")}
          source={relay.source}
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
          onLoadEnd={() => {
            const current = currentHost.current;
            if (current?.id === documentId) current.bridge.shellLoaded();
          }}
          onError={() => stop("load")}
          onHttpError={({ nativeEvent }) => {
            if (nativeEvent.url !== appDocument?.url) return;
            stop(
              nativeEvent.statusCode === 401 || nativeEvent.statusCode === 403 ? "denied" : "load",
            );
          }}
          onMessage={(event) => {
            const current = currentHost.current;
            if (current?.id === documentId) current.bridge.receive(event.nativeEvent.data);
          }}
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
