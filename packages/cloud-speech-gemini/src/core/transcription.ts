export const GEMINI_TRANSCRIPTION_MODEL = "gemini-transcribe-1";

// Gemini takes locales rather than bare language codes. Languages with several supported locales
// are absent when no single one fits every speaker, so they use automatic detection.
const LOCALES: Readonly<Record<string, string>> = {
  ar: "ar-EG",
  bg: "bg-BG",
  ca: "ca-ES",
  cs: "cs-CZ",
  da: "da-DK",
  de: "de-DE",
  el: "el-GR",
  en: "en-US",
  es: "es-419",
  fa: "fa-IR",
  fi: "fi-FI",
  fr: "fr-FR",
  he: "he-IL",
  hi: "hi-IN",
  hr: "hr-HR",
  hu: "hu-HU",
  id: "id-ID",
  it: "it-IT",
  ja: "ja-JP",
  ko: "ko-KR",
  mk: "mk-MK",
  ms: "ms-MY",
  nl: "nl-NL",
  pl: "pl-PL",
  ro: "ro-RO",
  ru: "ru-RU",
  sk: "sk-SK",
  sv: "sv-SE",
  th: "th-TH",
  tr: "tr-TR",
  uk: "uk-UA",
  vi: "vi-VN",
  zh: "cmn-Hans-CN",
};

export const geminiSpeechLanguages = {
  supportsLanguageDetection: true,
  languages: Object.keys(LOCALES),
};

export function transcriptionBody(input: {
  readonly audioBase64: string;
  readonly format: "wav" | "m4a";
  readonly language: string;
  readonly vocabulary: ReadonlyArray<string>;
}) {
  const locale = LOCALES[input.language];
  return {
    model: GEMINI_TRANSCRIPTION_MODEL,
    store: false,
    input: [{ type: "audio", data: input.audioBase64, mime_type: `audio/${input.format}` }],
    generation_config: {
      transcription_config: {
        language_codes: locale === undefined ? [] : [locale],
        custom_vocabulary: input.vocabulary,
      },
    },
  };
}

interface Interaction {
  readonly status?: string;
  readonly steps?: ReadonlyArray<{
    readonly type: string;
    readonly content?: ReadonlyArray<{ readonly type: string; readonly text?: string }>;
  }>;
}

/** The transcript, empty for silence, or null when Gemini did not finish the request. */
export function transcriptText({ status, steps = [] }: Interaction): string | null {
  if (status !== undefined && status !== "completed") return null;
  return steps
    .filter((step) => step.type === "model_output")
    .flatMap((step) => step.content ?? [])
    .map((part) => (part.type === "text" ? (part.text ?? "") : ""))
    .join("");
}

/** Gemini answers an invalid key with 400, which other providers use for a bad request. */
export const isRejectedKey = (status: number, body: string) =>
  status === 400 && body.includes("API_KEY_INVALID");
