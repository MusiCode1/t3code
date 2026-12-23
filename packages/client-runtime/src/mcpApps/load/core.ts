export type McpAppLoadFailure =
  | "asset"
  | "disconnected"
  | "denied"
  | "proof"
  | "access-cookie-failed"
  | "load"
  | "load-timeout"
  | "link"
  | "link-timeout"
  | "initialize-timeout"
  | "navigated"
  | "closed";

export type McpAppDocument = { readonly url: string; readonly proof: string };

export function mcpAppAssetOutcome(
  asset:
    | { readonly _tag: "Loading" }
    | { readonly _tag: "Failure"; readonly reason?: string }
    | { readonly _tag: "Success"; readonly url: string; readonly mcpAppDocumentProof?: string },
): McpAppDocument | McpAppLoadFailure | null {
  switch (asset._tag) {
    case "Loading":
      return null;
    case "Failure":
      switch (asset.reason) {
        case "disconnected":
          return "disconnected";
        case "missing-file-access":
          return "denied";
        default:
          return "asset";
      }
    case "Success":
      return asset.mcpAppDocumentProof
        ? { url: asset.url, proof: asset.mcpAppDocumentProof }
        : "proof";
  }
}

function mcpAppLoadFailure(
  current: McpAppLoadFailure | null,
  observed: McpAppLoadFailure,
): McpAppLoadFailure {
  return current === null || (current === "load" && observed === "denied") ? observed : current;
}

export function mcpAppRequestNeedsInteraction(method: string): boolean {
  return method !== "ui/initialize" && method !== "ping";
}

export function mcpAppLoadServiceName(server: string, tool: string): string {
  const name =
    server.toLowerCase() === "elevenlabs" ||
    (server === "codex_apps" && /^elevenlabs[_.-]/i.test(tool))
      ? "ElevenLabs"
      : server;
  return `\u2068${name}\u2069`;
}

export const MCP_APP_LOAD_TIMEOUT_MS = 15_000;
export const MCP_APP_INITIALIZE_TIMEOUT_MS = 10_000;

export function newMcpAppLoadAttempt(id: string, replayRevision?: string, relaySecret = "") {
  return {
    id,
    relaySecret,
    replayRevision,
    document: null as McpAppDocument | null,
    failure: null as McpAppLoadFailure | null,
    initialized: false,
    actionsEnabled: replayRevision === undefined,
  };
}

export type McpAppLoadAttempt = ReturnType<typeof newMcpAppLoadAttempt>;

export function updateMcpAppLoadAttempt(
  attempt: McpAppLoadAttempt,
  id: string,
  event: McpAppLoadFailure | McpAppDocument | "initialized" | "enable",
): McpAppLoadAttempt {
  if (attempt.id !== id) return attempt;
  if (typeof event !== "string") {
    return attempt.document === null && attempt.failure === null
      ? { ...attempt, document: event }
      : attempt;
  }
  if (event === "initialized") {
    return attempt.failure === null ? { ...attempt, initialized: true } : attempt;
  }
  if (event === "enable") {
    return attempt.failure === null && attempt.initialized
      ? { ...attempt, actionsEnabled: true }
      : attempt;
  }
  const failure = mcpAppLoadFailure(attempt.failure, event);
  return failure === attempt.failure ? attempt : { ...attempt, document: null, failure };
}

export function replaceMcpAppLoadAttempt(
  attempt: McpAppLoadAttempt,
  id: string,
  next: McpAppLoadAttempt,
  onlyAfterFailure: boolean,
): McpAppLoadAttempt {
  return attempt.id === id && (!onlyAfterFailure || attempt.failure !== null) ? next : attempt;
}

export function mcpAppLoadScopeKey(input: {
  readonly environmentId: string;
  readonly threadId: string;
  readonly conversationThreadId: string;
  readonly itemId: string;
  readonly app: {
    readonly attachmentId: string;
    readonly server: string;
    readonly tool: string;
    readonly resourceUri: string;
  };
}): string {
  return JSON.stringify([
    input.environmentId,
    input.threadId,
    input.conversationThreadId,
    input.itemId,
    input.app.attachmentId,
    input.app.server,
    input.app.tool,
    input.app.resourceUri,
  ]);
}
