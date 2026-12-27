import { CloudTtsUnavailableError, CloudTtsVoiceId } from "@t3tools/contracts/cloudTts";
import type { CloudTtsCatalogVoice } from "@t3tools/contracts/cloudTtsCatalog";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import { executeTtsProviderRequest, type ScopedTtsHttpClient } from "../cloudTtsProviderHttp.ts";
import { GEMINI_MAX_PCM_BYTES, GEMINI_SAMPLE_RATE, geminiPcmToWav } from "./geminiAudio.ts";

const elevenLabsPage = Schema.fromJsonString(
  Schema.Struct({
    voices: Schema.Array(
      Schema.Struct({
        voice_id: CloudTtsVoiceId,
        name: Schema.NonEmptyString,
        description: Schema.optionalKey(Schema.NullOr(Schema.String)),
      }),
    ),
    has_more: Schema.Boolean,
    next_page_token: Schema.optionalKey(Schema.NullOr(Schema.NonEmptyString)),
  }),
);

const geminiResponse = Schema.fromJsonString(
  Schema.Struct({
    steps: Schema.Array(
      Schema.Struct({
        type: Schema.String,
        content: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({
              type: Schema.String,
              data: Schema.optionalKey(Schema.String),
              mime_type: Schema.optionalKey(Schema.String),
            }),
          ),
        ),
      }),
    ),
  }),
);

const MAX_PAGE_BYTES = 4 * 1024 * 1024;
const MAX_PAGES = 100;
const MAX_GEMINI_RESPONSE_BYTES = Math.ceil(GEMINI_MAX_PCM_BYTES / 3) * 4 + 128 * 1024;

const readProviderJson = Effect.fn("CloudTtsCatalog.readProviderJson")(function* <A>(
  response: HttpClientResponse.HttpClientResponse,
  schema: Schema.Decoder<A>,
  maxBytes: number,
) {
  const unavailable = () => new CloudTtsUnavailableError();
  if (Number(response.headers["content-length"]) > maxBytes) return yield* unavailable();

  let bytes = 0;
  const text = yield* response.stream.pipe(
    Stream.mapError(unavailable),
    Stream.mapEffect((chunk) => {
      bytes += chunk.byteLength;
      return bytes > maxBytes ? Effect.fail(unavailable()) : Effect.succeed(chunk);
    }),
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (body, chunk) => body + chunk,
    ),
  );
  const decoded = Schema.decodeOption(schema)(text);
  return Option.isSome(decoded) ? decoded.value : yield* unavailable();
});

export const listElevenLabsVoices = Effect.fn("CloudTtsCatalog.listElevenLabsVoices")(function* (
  http: ScopedTtsHttpClient,
  apiKey: string,
) {
  const voices = new Map<string, CloudTtsCatalogVoice>();
  const visited = new Set<string>();
  let nextToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const request = HttpClientRequest.get("https://api.elevenlabs.io/v2/voices", {
      urlParams: {
        page_size: 100,
        include_total_count: false,
        ...(nextToken === undefined ? {} : { next_page_token: nextToken }),
      },
      headers: { "xi-api-key": apiKey, accept: "application/json" },
    });
    const data = yield* executeTtsProviderRequest(http, request).pipe(
      Effect.flatMap((response) => readProviderJson(response, elevenLabsPage, MAX_PAGE_BYTES)),
      Effect.scoped,
    );
    for (const voice of data.voices) {
      voices.set(voice.voice_id, {
        id: voice.voice_id,
        name: voice.name.slice(0, 256),
        ...(voice.description ? { description: voice.description.slice(0, 1_024) } : {}),
      });
    }
    if (!data.has_more) return [...voices.values()];
    if (!data.next_page_token || visited.has(data.next_page_token)) {
      return yield* new CloudTtsUnavailableError();
    }
    visited.add(data.next_page_token);
    nextToken = data.next_page_token;
  }
  return yield* new CloudTtsUnavailableError();
});

export const synthesizeGemini = Effect.fn("CloudTtsCatalog.synthesizeGemini")(function* (
  http: ScopedTtsHttpClient,
  apiKey: string,
  voiceId: string,
  text: string,
) {
  const request = HttpClientRequest.post(
    "https://generativelanguage.googleapis.com/v1beta/interactions",
  ).pipe(
    HttpClientRequest.setHeaders({ "x-goog-api-key": apiKey, accept: "application/json" }),
    HttpClientRequest.bodyJsonUnsafe({
      model: "gemini-3.8-flash-lite-tts",
      store: false,
      input: [{ type: "user_input", content: [{ type: "text", text }] }],
      response_format: { type: "audio", mime_type: "audio/l16", sample_rate: GEMINI_SAMPLE_RATE },
      generation_config: { speech_config: [{ voice: voiceId }] },
    }),
  );
  const response = yield* executeTtsProviderRequest(http, request);
  const data = yield* readProviderJson(response, geminiResponse, MAX_GEMINI_RESPONSE_BYTES);
  const audio = data.steps
    .filter((step) => step.type === "model_output")
    .flatMap((step) => step.content ?? [])
    .findLast((content) => content.type === "audio");
  const base64 = audio?.data;
  const [mime, ...parameters] =
    audio?.mime_type
      ?.toLowerCase()
      .split(";")
      .map((part) => part.trim()) ?? [];
  if (
    !base64 ||
    base64.length > Math.ceil(GEMINI_MAX_PCM_BYTES / 3) * 4 ||
    (mime !== undefined && mime !== "audio/l16") ||
    parameters.some((part) => part.startsWith("rate=") && part !== `rate=${GEMINI_SAMPLE_RATE}`)
  ) {
    return yield* new CloudTtsUnavailableError();
  }
  const wav = yield* Effect.try({
    try: () => geminiPcmToWav(Uint8Array.fromBase64(base64, { lastChunkHandling: "strict" })),
    catch: () => new CloudTtsUnavailableError(),
  });
  return wav ?? (yield* new CloudTtsUnavailableError());
});
