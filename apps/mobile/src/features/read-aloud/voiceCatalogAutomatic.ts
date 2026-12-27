import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { startSpeechSynthesis } from "@t3tools/client-runtime/voice-input";
import { CLOUD_TTS_MP3_MAX_BYTES } from "@t3tools/contracts/cloudTts";
import type { CloudTtsConfiguration } from "@t3tools/contracts/cloudTts";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import { File, Paths } from "expo-file-system";
import { requireOptionalNativeModule } from "expo";
import { gatewayFetch } from "../../lib/gateway";
import { uuidv4 } from "../../lib/uuid";
import { runSpeech } from "../voice-input/voiceDestination";
import { ReadAloudFailure, validateReadAloudMp3 } from "./readAloudFailure";
import { catalogVoice, type VoiceCatalogSelection } from "./voiceCatalogSelection";
import { validateReadAloudWav } from "./voiceCatalogWav";
import { bufferCatalogAudio, bufferLegacyServerAudio } from "./voiceCatalogTransport";

type AndroidSystemSpeech = {
  synthesize(id: string, text: string, locale: string, voice: string): Promise<string>;
  cancel(id: string): void;
};
const systemSpeech = requireOptionalNativeModule<AndroidSystemSpeech>("T3ReadAloudSystem");

async function systemAudio(text: string, voice: string, locale: string, signal: AbortSignal) {
  if (!systemSpeech) throw new ReadAloudFailure("configuration");
  signal.throwIfAborted();
  const id = uuidv4();
  const file = new File(Paths.cache, `t3-system-speech-${id}.wav`);
  const cancel = () => systemSpeech.cancel(id);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    // Android TTS engines cap an utterance in UTF-16 code units.
    if (text.length > 4_000) throw new ReadAloudFailure("input");
    await systemSpeech.synthesize(id, text, locale, voice);
    signal.throwIfAborted();
    if (file.size > CLOUD_TTS_MP3_MAX_BYTES) throw new ReadAloudFailure("audio");
    return await file.bytes();
  } finally {
    signal.removeEventListener("abort", cancel);
    if (file.exists) file.delete();
  }
}

export function automaticVoiceConfiguration(selection: VoiceCatalogSelection) {
  const voice = catalogVoice(selection);
  return {
    provider: selection.provider,
    voiceId: selection.voice || null,
    configured: selection.provider !== "off" && (voice === undefined || voice.voiceId !== ""),
    streaming: voice?.provider === "elevenlabs",
  };
}

export function automaticAudioFormat(selection: VoiceCatalogSelection | undefined) {
  return selection?.provider === "gemini" || selection?.provider === "system" ? "wav" : "mp3";
}

export function automaticAudioValidator(selection: VoiceCatalogSelection | undefined) {
  return automaticAudioFormat(selection) === "wav" ? validateReadAloudWav : validateReadAloudMp3;
}

export async function synthesizeAutomaticAudio(
  prepared: PreparedConnection,
  selection: VoiceCatalogSelection | undefined,
  settings: ReadAloudSettings,
  locale: string,
  text: string,
  signal: AbortSignal,
  allowed: () => boolean,
) {
  if (!selection) return bufferLegacyServerAudio(prepared, text, signal, allowed);
  const voice = catalogVoice(selection);
  if (voice) return bufferCatalogAudio(prepared, voice, text, signal, allowed);
  if (selection.provider === "off" || selection.provider === "gemini")
    throw new ReadAloudFailure("configuration");
  if (selection.provider === "system") {
    const language = settings.language !== "auto" ? settings.language : locale;
    return systemAudio(text, selection.voice, language, signal);
  }
  const speech = await runSpeech(
    startSpeechSynthesis(
      prepared,
      selection.provider,
      {
        text,
        model: selection.model,
        voice: selection.voice,
        speed: 1,
        language: settings.language,
      },
      allowed,
    ),
    signal,
    allowed,
  );
  const beforeSend = () => {
    signal.throwIfAborted();
    if (!allowed()) throw new ReadAloudFailure("authorization");
  };
  beforeSend();
  const response = await gatewayFetch(speech.url, { signal, redirect: "error" }, beforeSend);
  if (!response.ok || !response.body) throw new ReadAloudFailure("audio");
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      beforeSend();
      size += next.value.length;
      if (size > CLOUD_TTS_MP3_MAX_BYTES) throw new ReadAloudFailure("audio");
      parts.push(next.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const result = new Uint8Array(size);
  let length = 0;
  for (const part of parts) {
    result.set(part, length);
    length += part.length;
  }
  return result;
}

export function asLegacyServerVoice(configuration: {
  readonly provider: string;
  readonly voiceId: string | null;
  readonly configured: boolean;
}): CloudTtsConfiguration {
  if (configuration.provider !== "elevenlabs") throw new ReadAloudFailure("configuration");
  return { ...configuration, provider: "elevenlabs" };
}
