export interface VoiceLogger {
  liveInfo(event: string, detail?: Record<string, unknown>): void
  liveNoteAction(name: string, id: string): void
  liveNoteAudioOut(bytes: number): void
  liveNoteInbound(event: string, detail?: Record<string, unknown>): void
  liveNotePausedFrame(): void
  liveNoteSessionStarted(): void
  liveNoteTranscript(role: string, text: string, final: boolean): void
  liveResetCounters(): void
  liveSetPaused(paused: boolean): void
  liveSetState(state: string): void
  liveWarn(event: string, detail?: Record<string, unknown>): void
}
