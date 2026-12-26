import {
  canSubmitTranscript,
  deliveryHold,
  type DeliveryHold,
  type VoiceTarget,
} from "../core/voiceControls";

interface VoiceAccess {
  readonly target: VoiceTarget;
  readonly connected: boolean;
  readonly focused: boolean;
  readonly authorized: boolean;
  readonly blocked: boolean;
}

export interface CapturedRecording {
  readonly id: string;
  /** Ended by something other than the user pressing send, so it waits for them. */
  readonly interrupted: boolean;
}

export type RecordingFailure =
  | { readonly kind: "held"; readonly reason: DeliveryHold }
  | { readonly kind: "transcription"; readonly error: unknown }
  | { readonly kind: "no-speech" | "send" };

export interface DeliveryPorts {
  readonly access: () => VoiceAccess;
  readonly resume: () => Promise<unknown>;
  /** Returns the saved transcript when an earlier attempt already has one. */
  readonly transcribe: (id: string, signal: AbortSignal) => Promise<string>;
  readonly send: (id: string, text: string, signal: AbortSignal) => Promise<boolean>;
  readonly sent: (id: string) => void;
  readonly progress: (phase: "opening" | "transcribing" | "sending") => void;
  readonly failed: (failure: RecordingFailure) => void;
  readonly finished: () => void;
}

export interface RecordingPorts extends DeliveryPorts {
  readonly reserveFocus: () => () => void;
  readonly playbackRequested: boolean;
  readonly stopCurrent: () => void;
  readonly suspend: () => Promise<boolean>;
  /** The recording is on disk by the time this resolves. */
  readonly capture: (signal: AbortSignal) => Promise<CapturedRecording | null>;
}

async function deliver(
  ports: DeliveryPorts,
  id: string,
  started: VoiceTarget,
  signal: AbortSignal,
  dispatching: () => void,
) {
  const mayContinue = () => {
    const access = ports.access();
    const input = { ...access, started, current: access.target, cancelled: signal.aborted };
    const reason = deliveryHold(input);
    if (reason) ports.failed({ kind: "held", reason });
    return canSubmitTranscript(input);
  };
  if (!mayContinue()) return;
  ports.progress("transcribing");
  let transcript: string;
  try {
    transcript = await ports.transcribe(id, signal);
  } catch (error) {
    if (!signal.aborted) ports.failed({ kind: "transcription", error });
    return;
  }
  if (!transcript) {
    if (!signal.aborted) ports.failed({ kind: "no-speech" });
    return;
  }
  if (!mayContinue()) return;
  await ports.resume();
  if (!mayContinue()) return;
  dispatching();
  ports.progress("sending");
  const accepted = await ports.send(id, transcript, signal).catch(() => false);
  if (accepted) ports.sent(id);
  else if (!signal.aborted) ports.failed({ kind: "send" });
}

export function createVoiceRecording() {
  let operation: AbortController | null = null;
  let phase: "idle" | "capturing" | "delivering" | "dispatching" = "idle";

  const run = async (
    ports: DeliveryPorts,
    initial: "capturing" | "delivering",
    body: (signal: AbortSignal, started: VoiceTarget) => Promise<void>,
  ) => {
    if (operation) return;
    const controller = new AbortController();
    const { target } = ports.access();
    const started = { environmentId: target.environmentId, threadId: target.threadId };
    operation = controller;
    phase = initial;
    try {
      await body(controller.signal, started);
    } finally {
      if (!controller.signal.aborted) await ports.resume().catch(() => undefined);
      operation = null;
      phase = "idle";
      ports.finished();
    }
  };
  const dispatching = () => {
    phase = "dispatching";
  };

  return {
    phase: () => phase,
    cancel: () => operation?.abort(),
    async start(ports: RecordingPorts) {
      const access = ports.access();
      if (
        operation ||
        !canSubmitTranscript({
          ...access,
          started: access.target,
          current: access.target,
          cancelled: false,
        })
      )
        return;
      await run(ports, "capturing", async (signal, started) => {
        ports.progress("opening");
        const cancelReservation = ports.reserveFocus();
        let captured: CapturedRecording | null;
        try {
          if (ports.playbackRequested) ports.stopCurrent();
          if (!(await ports.suspend()) || signal.aborted) return;
          captured = await ports.capture(signal);
        } finally {
          cancelReservation();
        }
        if (!captured || captured.interrupted || signal.aborted) return;
        phase = "delivering";
        await deliver(ports, captured.id, started, signal, dispatching);
      });
    },
    /** Sends a recording saved earlier, only ever because the user asked for it. */
    deliver: (ports: DeliveryPorts, id: string) =>
      run(ports, "delivering", (signal, started) =>
        deliver(ports, id, started, signal, dispatching),
      ),
  };
}
