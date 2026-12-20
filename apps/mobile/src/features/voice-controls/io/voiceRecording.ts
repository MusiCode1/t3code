import { canSubmitTranscript, recordingStep, type VoiceTarget } from "../core/voiceControls";

interface VoiceAccess {
  readonly target: VoiceTarget;
  readonly connection: object | null;
  readonly focused: boolean;
  readonly authorized: boolean;
  readonly blocked: boolean;
}

interface RecordingPorts {
  readonly access: () => VoiceAccess;
  readonly playbackRequested: boolean;
  readonly stopCurrent: () => void;
  readonly suspend: () => Promise<boolean>;
  readonly resume: () => Promise<unknown>;
  readonly capture: (signal: AbortSignal, current: () => boolean) => Promise<string | null>;
  readonly send: (text: string, signal: AbortSignal) => Promise<boolean>;
  readonly started: () => void;
  readonly sending: () => void;
  readonly failed: () => void;
  readonly finished: () => void;
}

export function createVoiceRecording() {
  let operation: AbortController | null = null;
  let dispatching = false;
  return {
    active: () => operation !== null,
    isDispatching: () => dispatching,
    cancel: () => operation?.abort(),
    async start(ports: RecordingPorts) {
      if (operation) return;
      const { target, connection } = ports.access();
      const started = { ...target };
      const controller = new AbortController();
      const signal = controller.signal;
      const isCurrent = () => {
        const access = ports.access();
        return canSubmitTranscript({
          started,
          current: access.target,
          sameConnection: connection !== null && access.connection === connection,
          focused: access.focused,
          authorized: access.authorized,
          blocked: access.blocked,
          cancelled: signal.aborted,
        });
      };
      const start = recordingStep({
        stage: "start",
        current: isCurrent(),
        playbackRequested: ports.playbackRequested,
      });
      if (!start.includes("suspend")) return;
      operation = controller;
      ports.started();
      try {
        if (start.includes("stopCurrent")) ports.stopCurrent();
        const suspended = await ports.suspend();
        if (
          !recordingStep({ stage: "suspended", current: isCurrent(), suspended }).includes(
            "capture",
          )
        )
          return;
        const transcript = await ports.capture(signal, isCurrent);
        if (
          !recordingStep({ stage: "captured", current: isCurrent(), transcript }).includes("resume")
        )
          return;
        await ports.resume();
        if (
          !transcript ||
          !recordingStep({ stage: "resumed", current: isCurrent(), transcript }).includes("send")
        )
          return;
        dispatching = true;
        ports.sending();
        if (!(await ports.send(transcript, signal)) && !signal.aborted) ports.failed();
      } catch {
        if (isCurrent()) ports.failed();
      } finally {
        if (
          recordingStep({
            stage: "cleanup",
            current: isCurrent(),
            cancelled: signal.aborted,
          }).includes("resume")
        ) {
          await ports.resume().catch(() => undefined);
        }
        operation = null;
        dispatching = false;
        ports.finished();
      }
    },
  };
}
