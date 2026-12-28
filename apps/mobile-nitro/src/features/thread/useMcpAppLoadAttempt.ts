import {
  mcpAppAssetOutcome,
  newMcpAppLoadAttempt,
  replaceMcpAppLoadAttempt,
  updateMcpAppLoadAttempt,
  type McpAppLoadFailure,
} from "@t3tools/client-runtime/mcp-app-load/core";
import { bindNativeMcpAppLoad } from "@t3tools/client-runtime/mcp-app-load/native";
import {
  mcpAppReplayRevision,
  rememberMcpAppReplay,
} from "@t3tools/client-runtime/mcp-app-load/replay";
import type { McpAppHost } from "@t3tools/client-runtime/mcp-apps";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  mcpAppAllowAttribute,
  mcpAppFileName,
  mcpAppReferencesEqual,
  type McpAppReference,
} from "@t3tools/shared/mcpApp";
import { useMemo, useRef, useState, type RefObject } from "react";

import { randomUUID } from "../../platform/native.ts";
import { useAssetUrlState } from "../../state/assets.ts";
import { mcpAppRelayDocument } from "./mcpAppRelayDocument.ts";

export function useMcpAppLoadAttempt(props: {
  readonly environmentId: EnvironmentId;
  readonly loadScope: string;
  readonly app: McpAppReference;
  readonly revision: string;
  readonly replay?: boolean;
  readonly presentedFullscreen: boolean;
  readonly initialHeight: number;
}) {
  const { presentedFullscreen } = props;
  const [height, setHeight] = useState(props.initialHeight);
  const [attempt, setAttempt] = useState(() =>
    newMcpAppLoadAttempt(
      randomUUID(),
      mcpAppReplayRevision(props.loadScope) ?? (props.replay === true ? props.revision : undefined),
      randomUUID(),
    ),
  );
  const { id: documentId, document: appDocument, failure, replayRevision, relaySecret } = attempt;
  const [app, setApp] = useState(props.app);
  if (!mcpAppReferencesEqual(app, props.app)) {
    setApp(props.app);
    setHeight(props.initialHeight);
    setAttempt(newMcpAppLoadAttempt(randomUUID(), replayRevision, randomUUID()));
  }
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
  if (appDocument === null && failure === null && !presentedFullscreen) {
    const outcome = mcpAppAssetOutcome(asset);
    if (outcome !== null) setAttempt(updateMcpAppLoadAttempt(attempt, documentId, outcome));
  }
  const reopenDocument = () => {
    const revision = mcpAppReplayRevision(props.loadScope) ?? replayRevision;
    const next = newMcpAppLoadAttempt(randomUUID(), revision, randomUUID());
    setAttempt((current) => replaceMcpAppLoadAttempt(current, documentId, next, false));
  };
  const retry = () => {
    const revision = rememberMcpAppReplay(props.loadScope, replayRevision ?? props.revision);
    const next = newMcpAppLoadAttempt(randomUUID(), revision, randomUUID());
    setAttempt((current) => replaceMcpAppLoadAttempt(current, documentId, next, true));
  };
  // Teardown completions check this so a replaced document's late callback is ignored.
  const currentHostRef = useRef<{
    readonly id: string;
    readonly host: McpAppHost;
    readonly bridge: ReturnType<typeof bindNativeMcpAppLoad>;
  } | null>(null);
  const stop = (reason: McpAppLoadFailure) => {
    const current = currentHostRef.current;
    if (current?.id === documentId) current.bridge.stop(reason);
  };

  const source = useMemo(
    () =>
      appDocument === null
        ? null
        : {
            html: mcpAppRelayDocument(
              appDocument.url,
              mcpAppAllowAttribute(app.permissions),
              relaySecret,
              appDocument.proof,
              replayRevision !== undefined,
            ),
          },
    [appDocument, app.permissions, relaySecret, replayRevision],
  );
  const report = (event: McpAppLoadFailure | "initialized" | "enable") => {
    setAttempt((current) => updateMcpAppLoadAttempt(current, documentId, event));
  };
  const bindBridge = (
    host: McpAppHost,
    enableRelayActions: () => void,
    userActiveRef: RefObject<boolean>,
  ) =>
    bindNativeMcpAppLoad({
      secret: relaySecret,
      readOnly: replayRevision !== undefined,
      host,
      enableRelayActions,
      setUserActive: (active) => {
        userActiveRef.current = active;
      },
      onStop: (reason) => {
        if (currentHostRef.current?.host !== host) return;
        currentHostRef.current = null;
        report(reason);
      },
    });
  const shellLoaded = () => {
    const current = currentHostRef.current;
    if (current?.id === documentId) current.bridge.shellLoaded();
  };
  const receive = (data: string) => {
    const current = currentHostRef.current;
    if (current?.id === documentId) current.bridge.receive(data);
  };
  const enableActions = () => {
    const current = currentHostRef.current;
    if (current?.id === documentId && current.bridge.enableActions()) {
      report("enable");
    }
  };

  return {
    app,
    attempt,
    currentHostRef,
    height,
    setHeight,
    source,
    retry,
    reopenDocument,
    report,
    bindBridge,
    stop,
    shellLoaded,
    receive,
    enableActions,
  };
}
