// fork(mcp-app-load): Bind each saved card to a scoped, replaceable load attempt.
import { useNavigation } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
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
import type { McpAppReference } from "@t3tools/shared/mcpApp";
import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import Constants from "expo-constants";
import { type M, msg, T, useGT, Var, useMessages } from "gt-react-native";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { WebView } from "react-native-webview";

import * as Dialog from "../../components/ui/Dialog";

import { readUiTranslator } from "../../state/ui-language";

import { AppText as Text } from "../../components/ui/AppText";
import { shareGeneratedAttachment } from "../../lib/attachmentDownload";
import { mobileHtmlRenderTheme } from "../../lib/htmlRenderTheme";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useStableCallback } from "../../lib/useStableCallback";
import { uuidv4 } from "../../lib/uuid";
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
import { mcpAppLoadScopeKey } from "@t3tools/client-runtime/mcp-app-load/core";
import { useMcpAppLoadAttempt } from "./useMcpAppLoadAttempt";
import { McpAppLoadSlot } from "./McpAppLoadSlot";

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
  const fullscreen = props.displayMode === "fullscreen";
  const navigation = useNavigation();
  const openThread = useOpenLinkedThread();
  const openLocalPreview = useOpenLocalPreview();
  const previewTunnelOff = useEnvironmentPreviewTunnelOff(props.environmentId);
  const insets = useSafeAreaInsets();
  const [presentedFullscreen, setPresentedFullscreen] = useState(false);

  const { themeId, customThemes, themeAppearance, themeVariables, systemColorsActive } =
    useAppearancePreferences();
  const theme = mobileHtmlRenderTheme({
    themeId,
    customThemes,
    appearance: themeAppearance,
    variables: themeVariables,
    systemColors: systemColorsActive,
    platform: Platform.OS,
  });
  // fork(mcp-app-load)
  const load = useMcpAppLoadAttempt({
    ...props,
    presentedFullscreen,
    initialHeight: MCP_APP_INLINE_MAX_HEIGHT,
  });
  const { app, attempt, currentHostRef, height, setHeight, reopenDocument, report, bindBridge } =
    load;
  const { id: documentId, failure, replayRevision } = attempt;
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
  // Each keyed WebView owns its document host and reads changing context through `latest`.
  const attachWebView = useStableCallback((view: WebView<object> | null) => {
    if (view === null) return;
    const post = (message: unknown) =>
      view.injectJavaScript(
        `window.__t3McpAppReceive&&window.__t3McpAppReceive(${JSON.stringify(message)});true;`,
      );
    const requireCurrentDocument = () => {
      if (currentHostRef.current?.host !== documentHost) {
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
          if (currentHostRef.current?.host !== documentHost) return "inline";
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
          if (currentHostRef.current?.host === documentHost) current.onExitFullscreen?.();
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
        report("initialized");
      },
      onRequestTeardown: () => {
        const current = latest.current.props;
        void documentHost.teardown().then(() => {
          if (currentHostRef.current?.host !== documentHost) return;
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
    const bridge = bindBridge(documentHost, () => post({ enableActions: true }), userActive);
    setHost(documentHost);
    currentHostRef.current = { id: documentId, host: documentHost, bridge };
    return () => {
      if (currentHostRef.current?.host === documentHost) currentHostRef.current = null;
      // An unmount cannot wait: the request goes out before the view does.
      void documentHost.teardown();
      bridge.dispose();
      setHost((current) => (current === documentHost ? null : current));
    };
  });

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

  return (
    <McpAppLoadSlot
      load={load}
      fullscreen={fullscreen}
      framedHeight={framedHeight}
      marginBottom={ROW_BOTTOM_MARGIN}
      attach={attachWebView}
    />
  );
}
