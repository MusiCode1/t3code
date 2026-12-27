import { useMemo, useState } from "react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { McpAppLoadAttempt } from "@t3tools/client-runtime/mcp-app-load/core";

import { useAccessWebViewCookie } from "../../connection/useAccessWebViewCookie";
import { usePreparedConnection } from "../../state/session";
import { mcpAppRelayDocument } from "./mcpAppRelayDocument";

const ACCESS_COOKIE_TIMEOUT_MS = 15_000;

export function mcpAppAccessOrigin(httpBase: string | null, assetUrl: string | undefined) {
  if (httpBase === null || assetUrl === undefined) return undefined;
  try {
    const base = new URL(httpBase);
    const asset = new URL(assetUrl);
    if (
      base.protocol === "https:" &&
      asset.protocol === "https:" &&
      !base.username &&
      !base.password &&
      !asset.username &&
      !asset.password &&
      base.origin === asset.origin
    ) {
      return base.origin;
    }
  } catch {
    // An unrecognized route cannot establish a trusted origin.
  }
  return undefined;
}

export function useMcpAppRelaySource(
  environmentId: EnvironmentId,
  attempt: McpAppLoadAttempt,
  active: boolean,
  allow: string,
  android: boolean,
) {
  const connection = usePreparedConnection(android ? environmentId : null);
  const httpBase = connection._tag === "Some" ? connection.value.httpBaseUrl : null;
  const [binding, setBinding] = useState<{ documentId: string; httpBase: string }>();
  const { id, document, initialized, relaySecret, replayRevision } = attempt;
  const boundBase = binding?.documentId === id ? binding.httpBase : httpBase;
  if (active && boundBase !== null && binding?.documentId !== id) {
    setBinding({ documentId: id, httpBase: boundBase });
  }

  // Keep a linked, initialized document through a transient disconnect. A new
  // transport must not reuse the previous document or its cookie result.
  const disconnected =
    active && boundBase !== null && httpBase !== boundBase && (httpBase !== null || !initialized);
  const origin = active && !disconnected ? mcpAppAccessOrigin(boundBase, document?.url) : undefined;
  const cookie = useAccessWebViewCookie(origin, id, ACCESS_COOKIE_TIMEOUT_MS);
  const waiting = (android && boundBase === null) || cookie === "pending";
  const failure = disconnected
    ? "disconnected"
    : cookie === "failed"
      ? "access-cookie-failed"
      : null;
  const baseUrl = origin !== undefined && cookie === "access" ? `${origin}/` : undefined;
  const source = useMemo(
    () =>
      !active || waiting || failure !== null || document === null
        ? null
        : {
            html: mcpAppRelayDocument(
              document.url,
              allow,
              relaySecret,
              document.proof,
              replayRevision !== undefined,
            ),
            ...(baseUrl === undefined ? {} : { baseUrl }),
          },
    [active, waiting, failure, document, allow, relaySecret, replayRevision, baseUrl],
  );
  return { source, failure, cookie } as const;
}
