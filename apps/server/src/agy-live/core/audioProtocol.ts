/** The audio protocol `agy` speaks to the address in ANTIGRAVITY_MIC. Measured on agy 1.6.4. */
const SPEAKER_HELLO = "JETSKI-AUDIO/1 speaker rate=24000";
export const SPEAKER_ACCEPT = "\nJETSKI-AUDIO/1 OK\n";
const HEADER_BYTES = 5;
const MAX_HELLO_BYTES = 256;
const MAX_FRAME_BYTES = 1024 * 1024;
const AUDIO_TAG = 0x41; // "A"
const CLEAR_TAG = 0x43; // "C"

export type SpeakerEvent = Uint8Array | "accepted" | "clear";

/** Reads the speaker connection. Returns undefined once the bytes are not this protocol. */
export function makeSpeakerReader(): (chunk: Uint8Array) => SpeakerEvent[] | undefined {
  let pending: Buffer = Buffer.alloc(0);
  let accepted = false;
  let invalid = false;
  return (chunk) => {
    if (invalid) return undefined;
    pending = Buffer.concat([pending, chunk]);
    const events: SpeakerEvent[] = [];
    if (!accepted) {
      const end = pending.indexOf(0x0a);
      if (end === -1 && pending.length <= MAX_HELLO_BYTES) return events;
      if (end === -1 || pending.toString("latin1", 0, end) !== SPEAKER_HELLO) {
        invalid = true;
        return undefined;
      }
      accepted = true;
      pending = pending.subarray(end + 1);
      events.push("accepted");
    }
    while (pending.length >= HEADER_BYTES) {
      const tag = pending[0];
      const length = pending.readUInt32LE(1);
      if ((tag !== AUDIO_TAG && tag !== CLEAR_TAG) || length > MAX_FRAME_BYTES) {
        invalid = true;
        return undefined;
      }
      if (pending.length < HEADER_BYTES + length) break;
      const payload = pending.subarray(HEADER_BYTES, HEADER_BYTES + length);
      pending = pending.subarray(HEADER_BYTES + length);
      if (tag === CLEAR_TAG) events.push("clear");
      else if (length > 0) events.push(new Uint8Array(payload));
    }
    return events;
  };
}
