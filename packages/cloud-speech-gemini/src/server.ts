import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Schema from "effect/Schema";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { transcriptionBody, transcriptText } from "./core/transcription.ts";

export { geminiSpeechLanguages, isRejectedKey } from "./core/transcription.ts";

export const GEMINI_TRANSCRIPTION_URL =
  "https://generativelanguage.googleapis.com/v1beta/interactions";

class GeminiIncompleteError extends Schema.TaggedError<GeminiIncompleteError>()(
  "GeminiIncompleteError",
  {},
) {}

const Interaction = Schema.Struct({
  status: Schema.optionalKey(Schema.String),
  steps: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        type: Schema.String,
        content: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({ type: Schema.String, text: Schema.optionalKey(Schema.String) }),
          ),
        ),
      }),
    ),
  ),
});

export const geminiKeyHeader = (key: string) => HttpClientRequest.setHeader("x-goog-api-key", key);

export const geminiAudioBody = (
  audio: Uint8Array,
  format: "wav" | "m4a",
  language: string,
  vocabulary: ReadonlyArray<string>,
) =>
  HttpClientRequest.bodyJsonUnsafe(
    transcriptionBody({
      audioBase64: Base64.encode(audio),
      format,
      language,
      vocabulary,
    }),
  );

export const readGeminiTranscript = Effect.fn("CloudSpeechGemini.readTranscript")(function* (
  response: HttpClientResponse.HttpClientResponse,
) {
  const text = transcriptText(yield* HttpClientResponse.schemaBodyJson(Interaction)(response));
  return text === null ? yield* new GeminiIncompleteError() : { text };
});
