import {
  mcpAppActionLabel,
  mcpAppEnableLabel,
  mcpAppLoadCopy,
  mcpAppRetryLabel,
  mcpAppShowLabel,
} from "@t3tools/client-runtime/mcp-app-load/copy";
import type { McpAppLoadFailure } from "@t3tools/client-runtime/mcp-app-load/core";
import { useMessages } from "gt-react";

import { Button } from "~/components/ui/button";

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
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 text-start text-muted-foreground text-xs">
      {props.failure === undefined ? null : (
        <span role="status" className="min-w-0 wrap-anywhere">
          <bdi>{props.service}</bdi>
          {" · "}
          {m(mcpAppLoadCopy[props.failure])}
        </span>
      )}
      <Button
        size="sm"
        variant="ghost"
        aria-label={m(mcpAppActionLabel(action, props.service))}
        onClick={props.onAction}
      >
        {action}
      </Button>
    </div>
  );
}
