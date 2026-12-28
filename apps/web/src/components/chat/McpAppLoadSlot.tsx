import { mcpAppLoadServiceName } from "@t3tools/client-runtime/mcp-app-load/core";
import { mcpAppLoadingLabel } from "@t3tools/client-runtime/mcp-app-load/copy";
import type { McpAppReference } from "@t3tools/shared/mcpApp";
import { useMessages } from "gt-react";
import type { ReactNode } from "react";

import { McpAppLoadNotice } from "./McpAppLoadNotice";
import type { useMcpAppLoadAttempt } from "./useMcpAppLoadAttempt";

export function McpAppLoadSlot(props: {
  readonly load: ReturnType<typeof useMcpAppLoadAttempt>;
  readonly app: McpAppReference;
  readonly fullscreen: boolean;
  readonly renderFrame: (fullscreenNotice: ReactNode) => ReactNode;
}) {
  const { app, load, fullscreen } = props;
  const { attempt, retry, enableActions } = load;
  const { document, failure, initialized, actionsEnabled } = attempt;
  const m = useMessages();
  const service = mcpAppLoadServiceName(app.server, app.tool);
  const notice =
    failure !== null ? (
      <McpAppLoadNotice service={service} failure={failure} onAction={retry} />
    ) : document === null ? (
      <p
        role="status"
        className={
          fullscreen ? "p-3 text-muted-foreground text-xs" : "text-muted-foreground text-xs"
        }
      >
        {m(mcpAppLoadingLabel)}
      </p>
    ) : initialized && !actionsEnabled ? (
      <McpAppLoadNotice service={service} onAction={enableActions} />
    ) : null;
  if (!fullscreen && document === null) return notice;
  return (
    <>
      {!fullscreen ? notice : null}
      {props.renderFrame(fullscreen ? notice : null)}
    </>
  );
}
