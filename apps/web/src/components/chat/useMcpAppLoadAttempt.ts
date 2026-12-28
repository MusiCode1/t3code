import {
  mcpAppAssetOutcome,
  newMcpAppLoadAttempt,
  replaceMcpAppLoadAttempt,
  updateMcpAppLoadAttempt,
  type McpAppLoadFailure,
} from "@t3tools/client-runtime/mcp-app-load/core";
import {
  mcpAppReplayRevision,
  rememberMcpAppReplay,
} from "@t3tools/client-runtime/mcp-app-load/replay";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  MCP_APP_COLOR_SCHEME_PARAM,
  mcpAppFileName,
  type McpAppReference,
} from "@t3tools/shared/mcpApp";
import { useRef, useState } from "react";

import { useLongLivedAssetUrl } from "~/assets/longLivedAssetUrls";
import { randomUUID } from "~/lib/utils";

export function useMcpAppLoadAttempt(
  props: {
    readonly loadScope: string;
    readonly revision: string;
    readonly environmentId: EnvironmentId;
    readonly app: McpAppReference;
  },
  appearance: "light" | "dark",
) {
  const { app } = props;
  const [attempt, setAttempt] = useState(() =>
    newMcpAppLoadAttempt(randomUUID(), mcpAppReplayRevision(props.loadScope)),
  );
  const { id: documentId, document: appDocument, failure, replayRevision } = attempt;
  const frameActionsRef = useRef<{ id: string; enable: () => void } | null>(null);
  const retry = () => {
    const revision = rememberMcpAppReplay(props.loadScope, replayRevision ?? props.revision);
    const next = newMcpAppLoadAttempt(randomUUID(), revision);
    setAttempt((current) => replaceMcpAppLoadAttempt(current, documentId, next, true));
  };
  const resource = {
    _tag: "attachment" as const,
    attachmentId: app.attachmentId,
    fileName: mcpAppFileName(app),
    mimeType: "text/html",
    disposition: "inline" as const,
    renderIntent: "mcp-app" as const,
    mcpAppDocumentId: documentId,
  };
  const asset = useLongLivedAssetUrl(
    appDocument === null && failure === null ? props.environmentId : null,
    resource,
  );
  if (appDocument === null && failure === null) {
    const outcome = mcpAppAssetOutcome(asset);
    if (outcome !== null) {
      if (typeof outcome === "string") {
        setAttempt(updateMcpAppLoadAttempt(attempt, documentId, outcome));
      } else {
        const url = new URL(outcome.url);
        url.searchParams.set(MCP_APP_COLOR_SCHEME_PARAM, appearance);
        setAttempt(
          updateMcpAppLoadAttempt(attempt, documentId, { ...outcome, url: url.toString() }),
        );
      }
    }
  }

  const report = (event: McpAppLoadFailure | "initialized" | "enable") => {
    setAttempt((current) => updateMcpAppLoadAttempt(current, documentId, event));
  };
  const enableActions = () => {
    const current = frameActionsRef.current;
    if (current?.id !== documentId) return;
    current.enable();
    report("enable");
  };

  return { attempt, frameActionsRef, retry, report, enableActions };
}
