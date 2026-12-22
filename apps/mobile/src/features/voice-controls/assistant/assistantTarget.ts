import type { ScopedThreadRef } from "@t3tools/contracts";

export function sameAssistantTarget(
  left: ScopedThreadRef | null,
  right: ScopedThreadRef | null,
): boolean {
  return (
    left !== null &&
    right !== null &&
    left.environmentId === right.environmentId &&
    left.threadId === right.threadId
  );
}

export function selectAssistantTarget<T extends ScopedThreadRef>(
  targets: ReadonlyArray<T>,
  preferred: ScopedThreadRef | null,
): T | undefined {
  return targets.find((target) => sameAssistantTarget(target, preferred));
}

export type AssistantEnvironmentStatus = "loading" | "ready" | "denied" | "offline";

export function assistantEnvironmentStatus(input: {
  readonly phase: string;
  readonly authorized: boolean;
  readonly denied: boolean;
  readonly synchronized: boolean;
  readonly configured: boolean;
  readonly failed: boolean;
}): AssistantEnvironmentStatus {
  if (input.denied) return "denied";
  if (input.phase === "connecting" || input.phase === "available") return "loading";
  if (input.phase !== "connected" || input.failed) return "offline";
  return input.authorized && input.synchronized && input.configured ? "ready" : "loading";
}

export function assistantLauncherStatus(
  catalogReady: boolean,
  environments: ReadonlyMap<ScopedThreadRef["environmentId"], AssistantEnvironmentStatus>,
  preferred: ScopedThreadRef | null,
  hasTargets: boolean,
) {
  if (!catalogReady || (preferred && environments.get(preferred.environmentId) === "loading")) {
    return "loading";
  }
  if (hasTargets) return "targets";
  const statuses = [...environments.values()];
  if (statuses.includes("loading")) return "loading";
  return statuses.includes("denied") ? "denied" : "empty";
}
