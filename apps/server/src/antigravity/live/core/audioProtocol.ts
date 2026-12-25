/** The audio protocol `agy` speaks to the address in ANTIGRAVITY_MIC. Measured on agy 1.6.4. */
const SPEAKER_HELLO = "JETSKI-AUDIO/1 speaker rate=24000";
export const SPEAKER_ACCEPT = "\nJETSKI-AUDIO/1 OK\n";
const HEADER_BYTES = 5;
const MAX_HELLO_BYTES = 256;
const MAX_FRAME_BYTES = 1024 * 1024;
const NEWLINE = 0x0a;
const AUDIO_TAG = 0x41; // "A"
const CLEAR_TAG = 0x43; // "C"

export type SpeakerEvent = Uint8Array | "accepted" | "clear";

export interface SpeakerState {
  /** "invalid" once the bytes are not this protocol. */
  readonly phase: "hello" | "frames" | "invalid";
  readonly pending: Uint8Array;
}

export const newSpeaker: SpeakerState = { phase: "hello", pending: new Uint8Array() };
const invalid = { state: { phase: "invalid", pending: new Uint8Array() }, events: [] } as const;

export function joinBytes(first: Uint8Array, second: Uint8Array): Uint8Array {
  const joined = new Uint8Array(first.length + second.length);
  joined.set(first);
  joined.set(second, first.length);
  return joined;
}

/** Reads the next bytes of the speaker connection. */
export function readSpeaker(
  state: SpeakerState,
  chunk: Uint8Array,
): { readonly state: SpeakerState; readonly events: ReadonlyArray<SpeakerEvent> } {
  if (state.phase === "invalid") return invalid;
  const bytes = joinBytes(state.pending, chunk);
  const events: SpeakerEvent[] = [];
  let at = 0;
  if (state.phase === "hello") {
    const end = bytes.indexOf(NEWLINE);
    if (end === -1 && bytes.length <= MAX_HELLO_BYTES) {
      return { state: { phase: "hello", pending: bytes }, events };
    }
    if (end === -1 || new TextDecoder().decode(bytes.subarray(0, end)) !== SPEAKER_HELLO) {
      return invalid;
    }
    events.push("accepted");
    at = end + 1;
  }
  const view = new DataView(bytes.buffer);
  while (bytes.length - at >= HEADER_BYTES) {
    const tag = bytes[at];
    const length = view.getUint32(at + 1, true);
    if ((tag !== AUDIO_TAG && tag !== CLEAR_TAG) || length > MAX_FRAME_BYTES) return invalid;
    const end = at + HEADER_BYTES + length;
    if (bytes.length < end) break;
    if (tag === CLEAR_TAG) events.push("clear");
    else if (length > 0) events.push(bytes.slice(at + HEADER_BYTES, end));
    at = end;
  }
  return { state: { phase: "frames", pending: bytes.subarray(at) }, events };
}
