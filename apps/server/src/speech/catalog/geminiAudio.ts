import { CLOUD_TTS_MP3_MAX_BYTES } from "@t3tools/contracts/cloudTts";

export const GEMINI_SAMPLE_RATE = 24_000;
const WAV_HEADER_BYTES = 44;
export const GEMINI_MAX_PCM_BYTES = CLOUD_TTS_MP3_MAX_BYTES - WAV_HEADER_BYTES;

export function geminiPcmToWav(pcm: Uint8Array): Uint8Array | undefined {
  const blockAlign = 2;
  if (pcm.length === 0 || pcm.length > GEMINI_MAX_PCM_BYTES || pcm.length % blockAlign !== 0) {
    return undefined;
  }
  const wav = new Uint8Array(WAV_HEADER_BYTES + pcm.length);
  const header = new DataView(wav.buffer);
  header.setUint32(0, 0x52494646); // RIFF
  header.setUint32(4, wav.length - 8, true);
  header.setUint32(8, 0x57415645); // WAVE
  header.setUint32(12, 0x666d7420); // fmt
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, GEMINI_SAMPLE_RATE, true);
  header.setUint32(28, GEMINI_SAMPLE_RATE * blockAlign, true);
  header.setUint16(32, blockAlign, true);
  header.setUint16(34, 16, true);
  header.setUint32(36, 0x64617461); // data
  header.setUint32(40, pcm.length, true);
  wav.set(pcm, WAV_HEADER_BYTES);
  return wav;
}
