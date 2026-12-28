import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  createReadAloudController,
  type ReadAloudPorts,
  type ReadAloudState,
} from "./readAloudController";
import {
  ReadAloudFailure,
  type ReadAloudFailureReason,
  readAloudFailure,
} from "./readAloudFailure";
import {
  createReadAloudPlayback,
  type ReadAloudFile,
  type ReadAloudNative,
  type ReadAloudPlaybackState,
  type ReadAloudStreamFile,
  type ReadAloudStreamConsumer,
} from "./readAloudPlayback";
import type { ReadAloudSegment, ReadAloudSelection } from "./readAloudText";
import type { ReadAloudCapture, ReadAloudDiagnostic } from "./readAloudDiagnostic";
import type { SchedulePlaybackTask } from "@t3tools/voice-kit/tts-request-queue";

type SessionVoice = {
  readonly provider: string;
  readonly voiceId: string | null;
  readonly configured: boolean;
  readonly streaming?: boolean;
};

export type ReadAloudSessionState = {
  readonly controller: ReadAloudState | { readonly kind: "starting" };
  readonly failure: ReadAloudFailureReason | "recording" | "rate-limited" | null;
  readonly playback: ReadAloudPlaybackState | null;
};

export function createReadAloudSession(
  ports: Omit<ReadAloudPorts, "output" | "stateChanged" | "capture"> & {
    readonly diagnostic?: ReadAloudDiagnostic;
    readonly ref: ScopedThreadRef;
    readonly configurationIdentity: () => string;
    readonly configuration: (signal: AbortSignal, canSend: () => boolean) => Promise<SessionVoice>;
    readonly acquire: (cancel: () => void) => {
      owns(): boolean;
      activate(): Promise<boolean>;
      release(): Promise<void>;
    };
    readonly native: () => ReadAloudNative;
    readonly synthesize: (
      text: string,
      signal: AbortSignal,
      canSend: () => boolean,
    ) => Promise<Uint8Array>;
    readonly stream?: (
      configuration: SessionVoice,
      ...args: Parameters<ReadAloudStreamConsumer>
    ) => Promise<void>;
    readonly openStream?: () => Promise<ReadAloudStreamFile>;
    readonly validateAudio?: (bytes: Uint8Array) => void;
    readonly write: (bytes: Uint8Array) => Promise<ReadAloudFile>;
    readonly now: () => number;
    readonly schedule: SchedulePlaybackTask;
    readonly changed: () => void;
  },
) {
  let state: ReadAloudSessionState = { controller: { kind: "off" }, failure: null, playback: null };
  let current: ReturnType<typeof generation> | undefined;
  let retrySegments: readonly ReadAloudSegment[] = [];
  let disposed = false;
  let revision = 0;
  const publish = (next: ReadAloudSessionState) => {
    state = next;
    ports.changed();
  };
  const stop = (
    failure: ReadAloudSessionState["failure"] = null,
    unplayed: readonly ReadAloudSegment[] = [],
  ) => {
    const operation = ++revision;
    const previous = current;
    current = undefined;
    previous?.close();
    if (revision === operation) {
      retrySegments = unplayed;
      publish({ controller: { kind: "off" }, playback: null, failure });
    }
    return operation;
  };
  function generation(
    capture: ReadAloudCapture | undefined,
    held: boolean,
    unplayed: readonly ReadAloudSegment[],
  ) {
    const abort = new AbortController();
    let playback: ReturnType<typeof createReadAloudPlayback> | undefined;
    let controller: ReturnType<typeof createReadAloudController> | undefined;
    let token: ReturnType<typeof ports.acquire> | undefined;
    let unwatch: (() => void) | undefined;
    let configured: SessionVoice | undefined;
    let configurationIdentity: string | undefined;
    let native: ReadAloudNative | undefined;
    let suspended = held;
    let streamSynthesis = false;
    let initialSelection: ReadAloudSelection | undefined;
    const owns = () =>
      !disposed &&
      current === active &&
      !abort.signal.aborted &&
      (suspended || token?.owns() === true);
    const acquire = () =>
      ports.acquire(() => {
        if (current === active && !suspended) stop("recording");
      });
    const canSend = () => {
      if (!owns()) {
        capture?.record("can-request", {
          ownership: false,
          canRequest: false,
          rejectionReason: "closed",
        });
        return false;
      }
      const access = ports.access(ports.ref);
      const rejectionReason = !owns()
        ? "closed"
        : !(
              configurationIdentity === undefined ||
              configurationIdentity === ports.configurationIdentity()
            )
          ? "configuration"
          : access.kind !== "ready"
            ? access.kind === "reconnecting"
              ? "reconnecting"
              : "access"
            : !access.permitted
              ? "scope"
              : access.runDispatchProvenance !== true
                ? "provenance"
                : access.environment.capabilities.cloudVoiceSynthesis !== true
                  ? "capability"
                  : !access.configured
                    ? "configuration"
                    : "none";
      capture?.record("can-request", { canRequest: rejectionReason === "none", rejectionReason });
      return rejectionReason === "none";
    };
    const waitForReady = (signal: AbortSignal): Promise<void> | undefined => {
      signal.throwIfAborted();
      if (!owns()) throw new ReadAloudFailure("failed");
      if (ports.access(ports.ref).kind !== "reconnecting") {
        if (!canSend()) throw new ReadAloudFailure("authorization");
        return;
      }
      return new Promise<void>((resolve) => {
        let remove = () => {};
        let done = false;
        const wake = () => {
          if (
            done ||
            (!signal.aborted && owns() && ports.access(ports.ref).kind === "reconnecting")
          )
            return;
          done = true;
          remove();
          signal.removeEventListener("abort", wake);
          resolve();
        };
        signal.addEventListener("abort", wake, { once: true });
        remove = ports.watchAccess(ports.ref, wake);
        if (done) remove();
        else wake();
      });
    };
    const failed = (error: unknown, pending = unplayed) => {
      if (!owns()) return;
      capture?.record("failure", { result: "failure" });
      const failure = readAloudFailure(error);
      stop(
        failure instanceof ReadAloudFailure
          ? failure.detail
          : failure.reason === "rate-limited"
            ? "rate-limited"
            : "failed",
        pending,
      );
    };
    const preparePlayback = (generation: string) => {
      if (playback || !native || !owns()) return;
      const stream =
        (configured?.streaming ?? streamSynthesis) && ports.openStream ? ports.stream : undefined;
      const configuration = configured!;
      const next = createReadAloudPlayback({
        ...ports,
        stream:
          stream &&
          (async (text, signal, allowed, append) => {
            const permitted = () => allowed() && canSend();
            let waiting: Promise<void> | undefined;
            while ((waiting = waitForReady(signal))) await waiting;
            if (!permitted()) throw new ReadAloudFailure("authorization");
            capture?.record("synthesize-entered");
            await stream(configuration, text, signal, permitted, append);
          }),
        capture,
        native: native!,
        generation: generation,
        provider: configured!.provider,
        owns,
        canRequest: canSend,
        async synthesize(text, signal, allowed) {
          const permitted = () => allowed() && canSend();
          let waiting: Promise<void> | undefined;
          while ((waiting = waitForReady(signal))) await waiting;
          if (!permitted()) throw new ReadAloudFailure("authorization");
          capture?.record("configuration", { result: "start" });
          const fresh = await ports.configuration(signal, permitted);
          capture?.record("configuration", { result: "success", configured: fresh.configured });
          while ((waiting = waitForReady(signal))) await waiting;
          if (!permitted()) throw new ReadAloudFailure("authorization");
          if (
            !fresh.configured ||
            fresh.provider !== configured?.provider ||
            fresh.voiceId !== configured?.voiceId
          )
            throw new ReadAloudFailure("configuration");
          capture?.record("synthesize-entered");
          const bytes = await ports.synthesize(text, signal, permitted);
          while ((waiting = waitForReady(signal))) await waiting;
          if (!permitted()) throw new ReadAloudFailure("authorization");
          return bytes;
        },
        changed(playbackState) {
          if (owns()) publish({ ...state, playback: playbackState });
        },
        failed,
      });
      if (!owns()) {
        void next.dispose().catch(() => {});
        return;
      }
      playback = next;
      if (suspended) next.setHeld(true);
      // These segments precede any output admitted after the new controller's marker.
      for (const [segmentIndex, segment] of unplayed.entries()) {
        next.accept({
          kind: "segment",
          generation,
          segment: { ...segment, order: { seq: -1, segmentIndex } },
        });
      }
      unplayed = [];
    };
    const active = {
      close() {
        capture?.end(controller ? "closed" : "startup-failed");
        abort.abort();
        unwatch?.();
        controller?.disable();
        const nativeCleanup = playback?.dispose() ?? native?.detach() ?? Promise.resolve();
        // Detach is acknowledged before the token's orderly release and cache cleanup finish.
        void nativeCleanup
          .catch(() => {})
          .then(() => token?.release())
          .catch(() => {});
      },
      async start() {
        try {
          const initial = ports.access(ports.ref);
          if (disposed || current !== active) return;
          const reason =
            initial.kind === "unavailable"
              ? initial.reason
              : initial.kind === "reconnecting"
                ? "connection"
                : initial.environment.environmentId !== ports.ref.environmentId
                  ? "identity"
                  : !initial.permitted
                    ? "scope"
                    : initial.runDispatchProvenance !== true ||
                        initial.environment.capabilities.cloudVoiceSynthesis !== true
                      ? "capability"
                      : !initial.configured
                        ? "configuration"
                        : null;
          if (reason !== null) {
            const operation = stop();
            if (revision === operation)
              publish({
                controller: { kind: "unavailable", reason },
                failure: null,
                playback: null,
              });
            return;
          }
          streamSynthesis =
            initial.kind === "ready" &&
            initial.environment.capabilities.cloudVoiceSynthesisStream === true &&
            ports.stream !== undefined &&
            ports.openStream !== undefined;
          if (!suspended) token = acquire();
          if (!owns()) {
            if (current === active) stop("recording");
            else void token?.release().catch(() => {});
            return;
          }
          const removeWatch = ports.watchAccess(ports.ref, () => {
            if (!owns()) return;
            if (
              configurationIdentity !== undefined &&
              ports.configurationIdentity() !== configurationIdentity
            ) {
              stop("configuration");
              return;
            }
            const access = ports.access(ports.ref);
            if (
              access.kind === "unavailable" ||
              (access.kind === "ready" && (!access.permitted || !access.configured))
            ) {
              stop(access.kind === "ready" && access.permitted ? "configuration" : "authorization");
            }
          });
          if (!owns()) {
            removeWatch();
            return;
          }
          unwatch = removeWatch;
          try {
            if (!canSend()) {
              stop("authorization");
              return;
            }
            configurationIdentity = ports.configurationIdentity();
            capture?.record("configuration", { result: "start" });
            configured = await ports.configuration(abort.signal, canSend);
            capture?.record("configuration", {
              result: "success",
              configured: configured.configured,
            });
            if (!owns()) return;
            if (configurationIdentity !== ports.configurationIdentity()) {
              stop("configuration");
              return;
            }
            if (!configured.configured) {
              stop("configuration");
              return;
            }
            if (!canSend()) {
              stop("authorization");
              return;
            }
            if ((!suspended && !(await token?.activate())) || !owns()) {
              if (current === active) stop("recording");
              return;
            }
            native = ports.native();
            if (!owns()) {
              await native.detach();
              return;
            }
            controller = createReadAloudController({
              canAnnounce: () => playback?.idle === true && !suspended,
              ...ports,
              // Android limits system speech input in UTF-16 code units.
              ...(configured.provider === "system" ? { maxSegmentCodePoints: 2_000 } : {}),
              capture,
              output(output) {
                capture?.record("output", {
                  result: output.kind === "segment" ? "segments" : "cancel-item",
                });
                if (output.kind === "cancel-generation") {
                  void playback?.dispose().catch(() => {});
                  return;
                }
                const ownership = owns();
                capture?.record("output", { ownership });
                if (!ownership) return;
                playback?.accept(output);
              },
              stateChanged(next) {
                if (!owns()) return;
                if (next.kind === "pending" || next.kind === "active") {
                  preparePlayback(next.generation);
                  playback?.refresh();
                  if (!owns()) return;
                }
                publish({ ...state, controller: next });
                if (owns() && (next.kind === "unavailable" || next.kind === "error")) {
                  current = undefined;
                  active.close();
                }
              },
            });
            controller.enable(ports.ref);
            if (owns() && initialSelection) controller.enqueueSelection(initialSelection);
            initialSelection = undefined;
          } catch (error) {
            failed(error);
          }
        } finally {
          if (controller === undefined) capture?.end("startup-failed");
        }
      },
      enqueueSelection(input: ReadAloudSelection) {
        if (controller) controller.enqueueSelection(input);
        else initialSelection = input;
      },
      stopCurrent() {
        initialSelection = undefined;
        playback?.clear(true);
        controller?.stopCurrent();
      },
      async suspendForRecording() {
        if (!controller || suspended || !owns()) return false;
        suspended = true;
        controller.continueReply();
        playback?.setHeld(true);
        const previous = token;
        token = undefined;
        await previous?.release();
        return owns();
      },
      async resumeAfterRecording() {
        if (!suspended || !owns()) return;
        const next = acquire();
        token = next;
        try {
          const activated = await next.activate();
          if (!owns() || token !== next) return;
          if (!activated || !next.owns()) {
            stop("recording");
            return;
          }
          suspended = false;
          playback?.setHeld(false);
        } catch (error) {
          failed(error);
        }
      },
      pause() {
        playback?.setRequested(false);
      },
      play() {
        playback?.setRequested(true);
      },
      navigate(direction: -1 | 1) {
        playback?.navigate(direction);
      },
    };
    return active;
  }
  const start = (held: boolean, unplayed: readonly ReadAloudSegment[] = []) => {
    retrySegments = [];
    revision++;
    const capture = ports.diagnostic?.begin(ports.ref);
    try {
      const next = generation(capture, held, unplayed);
      current = next;
      publish({ controller: { kind: "starting" }, failure: null, playback: null });
      void next.start();
    } catch (error) {
      capture?.end("startup-failed");
      throw error;
    }
  };
  return {
    getSnapshot: () => state,
    toggle(held = false) {
      if (disposed) return;
      if (current) stop();
      else start(held);
    },
    retry() {
      if (!disposed && !current && (state.failure !== null || state.controller.kind === "error")) {
        start(false, retrySegments);
      }
    },
    disable() {
      if (current) stop();
    },
    enqueueSelection(input: ReadAloudSelection) {
      if (!current) return false;
      current.enqueueSelection(input);
      return true;
    },
    stopCurrent() {
      current?.stopCurrent();
    },
    suspendForRecording() {
      return current?.suspendForRecording() ?? Promise.resolve(false);
    },
    resumeAfterRecording() {
      return current?.resumeAfterRecording() ?? Promise.resolve();
    },
    pause() {
      current?.pause();
    },
    play() {
      current?.play();
    },
    previous() {
      current?.navigate(-1);
    },
    next() {
      current?.navigate(1);
    },
    dispose() {
      disposed = true;
      stop();
    },
  };
}
