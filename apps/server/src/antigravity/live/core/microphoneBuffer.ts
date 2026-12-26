import { joinBytes } from "./audioProtocol.ts";

const MICROPHONE_FRAME_MS = 40;
/** 40 ms of 16 kHz mono PCM16. */
export const MICROPHONE_FRAME_BYTES = 1280;
/** Held back after silence so uneven network arrival does not cut words. */
const START_BYTES = MICROPHONE_FRAME_BYTES * 3;
/** Older audio is dropped beyond this, so a stalled network never leaves the call lagging. */
const MAX_FRAMES = 25;
const MAX_BYTES = MICROPHONE_FRAME_BYTES * MAX_FRAMES;

/** Turns uneven client audio into the steady stream, silence included, that `agy` reads. */
interface MicrophoneBuffer {
  readonly pending: Uint8Array;
  readonly playing: boolean;
  readonly dueMs: number;
  readonly wakeMs: number;
}

export const emptyMicrophone: MicrophoneBuffer = {
  pending: new Uint8Array(),
  playing: false,
  dueMs: 0,
  wakeMs: 0,
};

export function pushMicrophone(buffer: MicrophoneBuffer, pcm: Uint8Array): MicrophoneBuffer {
  const joined = joinBytes(buffer.pending, pcm);
  // Whole samples only: an odd offset would turn every later sample into noise.
  const excess = Math.max(0, joined.length - MAX_BYTES);
  return { ...buffer, pending: joined.subarray(excess + (excess % 2)) };
}

export function nextMicrophoneFrame(buffer: MicrophoneBuffer, nowMs: number) {
  if (nowMs < buffer.wakeMs) return { buffer, waitMs: buffer.wakeMs - nowMs };

  // Recover from stalls at up to twice the normal rate. Time spent waiting for
  // the first audio must never count as a backlog to play through.
  const oldestMs = nowMs - MAX_FRAMES * MICROPHONE_FRAME_MS;
  const startMs = buffer.playing ? Math.max(buffer.dueMs, oldestMs) : nowMs;
  const dueMs = startMs + MICROPHONE_FRAME_MS;
  const wakeMs = Math.max(dueMs, nowMs + MICROPHONE_FRAME_MS / 2);

  const { pending } = buffer;
  const playing = buffer.playing ? pending.length > 0 : pending.length >= START_BYTES;
  const frame = new Uint8Array(MICROPHONE_FRAME_BYTES);
  if (playing) frame.set(pending.subarray(0, MICROPHONE_FRAME_BYTES));
  return {
    buffer: {
      pending: playing ? pending.subarray(MICROPHONE_FRAME_BYTES) : pending,
      playing,
      dueMs,
      wakeMs,
    },
    frame,
    waitMs: wakeMs - nowMs,
  };
}
