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
