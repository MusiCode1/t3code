export type VoiceMode = "write" | "read" | "live";

interface ModeContext {
  readonly mode: VoiceMode;
  readonly liveBusy: boolean;
  readonly recordingBusy: boolean;
  readonly canRead: boolean;
  readonly canLive: boolean;
}

export function canSelectMode(context: ModeContext, mode: VoiceMode): boolean {
  if (mode === context.mode) return true;
  if (context.liveBusy || context.recordingBusy) return false;
  return mode === "write" || (mode === "read" ? context.canRead : context.canLive);
}

export interface VoiceTarget {
  readonly environmentId: string;
  readonly threadId: string;
}

export function canSubmitTranscript(input: {
  readonly started: VoiceTarget;
  readonly current: VoiceTarget;
  readonly sameConnection: boolean;
  readonly focused: boolean;
  readonly authorized: boolean;
  readonly blocked: boolean;
  readonly cancelled: boolean;
}): boolean {
  return (
    input.started.environmentId === input.current.environmentId &&
    input.started.threadId === input.current.threadId &&
    input.sameConnection &&
    input.focused &&
    input.authorized &&
    !input.blocked &&
    !input.cancelled
  );
}
