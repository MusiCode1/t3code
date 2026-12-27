import { CLOUD_TTS_MP3_MAX_BYTES } from "@t3tools/contracts/cloudTts";
import { ReadAloudFailure } from "./readAloudFailure";

export function validateReadAloudWav(bytes: Uint8Array) {
  const header = (at: number, tag: string) =>
    [...tag].every((letter, index) => bytes[at + index] === letter.charCodeAt(0));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    bytes.byteLength < 46 ||
    bytes.byteLength > CLOUD_TTS_MP3_MAX_BYTES ||
    !header(0, "RIFF") ||
    !header(8, "WAVE") ||
    view.getUint32(4, true) !== bytes.byteLength - 8
  )
    throw new ReadAloudFailure("audio");
  let pcmBlock = 0;
  let audioLength = 0;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const length = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (start + length > bytes.length) throw new ReadAloudFailure("audio");
    if (header(offset, "fmt ") && length >= 16) {
      const channels = view.getUint16(start + 2, true);
      const rate = view.getUint32(start + 4, true);
      const block = view.getUint16(start + 12, true);
      const bits = view.getUint16(start + 14, true);
      if (
        view.getUint16(start, true) === 1 &&
        channels >= 1 &&
        channels <= 2 &&
        rate > 0 &&
        bits === 16 &&
        block === channels * 2
      )
        pcmBlock = block;
    }
    if (header(offset, "data")) audioLength = length;
    offset = start + length + (length % 2);
  }
  if (!pcmBlock || !audioLength || audioLength % pcmBlock !== 0)
    throw new ReadAloudFailure("audio");
}
