import { joinBytes } from "./audioProtocol.ts";

export const MICROPHONE_FRAME_MS = 40;
/** 40 ms of 16 kHz mono PCM16. */
export const MICROPHONE_FRAME_BYTES = 1280;
/** Held back after silence so uneven network arrival does not cut words. */
const START_BYTES = MICROPHONE_FRAME_BYTES * 2;
/** Older audio is dropped beyond this, so a stalled network never leaves the call lagging. */
const MAX_BYTES = MICROPHONE_FRAME_BYTES * 25;

/** Turns uneven client audio into the steady stream, silence included, that `agy` reads. */
export interface MicrophoneBuffer {
  readonly pending: Uint8Array;
  readonly playing: boolean;
}

export const emptyMicrophone: MicrophoneBuffer = { pending: new Uint8Array(), playing: false };

export function pushMicrophone(buffer: MicrophoneBuffer, pcm: Uint8Array): MicrophoneBuffer {
  const joined = joinBytes(buffer.pending, pcm);
  // Whole samples only: an odd offset would turn every later sample into noise.
  const excess = Math.max(0, joined.length - MAX_BYTES);
  return { ...buffer, pending: joined.subarray(excess + (excess % 2)) };
}

export function nextMicrophoneFrame({ pending, playing }: MicrophoneBuffer): {
  readonly buffer: MicrophoneBuffer;
  readonly frame: Uint8Array;
} {
  const frame = new Uint8Array(MICROPHONE_FRAME_BYTES);
  const hasSpeech = playing ? pending.length > 0 : pending.length >= START_BYTES;
  if (!hasSpeech) return { buffer: { pending, playing: false }, frame };
  frame.set(pending.subarray(0, MICROPHONE_FRAME_BYTES));
  return { buffer: { pending: pending.subarray(MICROPHONE_FRAME_BYTES), playing: true }, frame };
}
