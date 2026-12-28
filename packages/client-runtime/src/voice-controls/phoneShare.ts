import type { VoiceTarget } from "./voiceControls.ts";

export function sameThread(a: VoiceTarget | null, b: VoiceTarget | null): boolean {
  return (
    a !== null && b !== null && a.environmentId === b.environmentId && a.threadId === b.threadId
  );
}

export function phoneRecovery(input: {
  readonly owner: VoiceTarget | null;
  readonly target: VoiceTarget;
  readonly previouslyActive: boolean;
  readonly leaseValid: boolean;
  readonly connected: boolean;
  readonly authorized: boolean;
  readonly stopped: boolean;
}) {
  if (
    !input.previouslyActive ||
    !input.leaseValid ||
    input.stopped ||
    !sameThread(input.owner, input.target)
  )
    return "stop";
  if (!input.connected) return "wait";
  return input.authorized ? "restore" : "stop";
}
