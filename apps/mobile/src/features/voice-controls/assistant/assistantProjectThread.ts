import type { AssistantEnvironmentStatus } from "./assistantTarget";

export type AssistantProjectStatus =
  | "loading"
  | "ready"
  | "offline"
  | "denied"
  | "missing"
  | "unsupported";

export function resolveAssistantProjectStatus(input: {
  readonly catalogReady: boolean;
  readonly environmentStatus: AssistantEnvironmentStatus | undefined;
  readonly projectExists: boolean;
  readonly canRead: boolean;
}): AssistantProjectStatus {
  if (!input.catalogReady) return "loading";
  if (!input.environmentStatus) return "missing";
  if (input.environmentStatus === "loading") return "loading";
  if (input.environmentStatus === "denied") return "denied";
  if (input.environmentStatus === "offline") return "offline";
  if (!input.projectExists) return "missing";
  if (!input.canRead) return "unsupported";
  return "ready";
}
