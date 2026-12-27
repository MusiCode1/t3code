import {
  CLOUD_TTS_MP3_MAX_BYTES,
  CLOUD_TTS_TIMEOUT_MS,
  CloudTtsBodyTooLargeError,
  CloudTtsError,
  CloudTtsInputError,
  CloudTtsRateLimitError,
  CloudTtsTimeoutError,
  CloudTtsUnavailableError,
} from "@t3tools/contracts/cloudTts";
import { EnvironmentHttpCommonError } from "@t3tools/contracts/environmentHttp";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { PreparedConnection } from "../connection/model.ts";
import { requestVoiceEnvironment } from "./environment.ts";

type CatalogVoiceProvider = "elevenlabs" | "gemini";
type CatalogCredential = "tts" | "legacy-speech";
type CatalogSynthesis = {
  readonly provider: CatalogVoiceProvider;
  readonly credential: CatalogCredential;
  readonly voiceId: string;
  readonly requestId: string;
  readonly text: string;
};

export const getCloudTtsVoiceCatalog = (
  prepared: PreparedConnection,
  provider: CatalogVoiceProvider,
  credential: CatalogCredential,
  canSend: () => boolean,
) => {
  const query = { provider, credential };
  return requestVoiceEnvironment({
    group: "cloudTtsCatalog",
    prepared,
    method: "GET",
    canSend,
    path: (urls) => urls.list({ query }),
    run: ({ client, headers }) => client.list({ headers, query }),
  });
};

export const updateCloudTtsCatalogKey = (
  prepared: PreparedConnection,
  provider: CatalogVoiceProvider,
  key: string | null,
  canSend: () => boolean,
) =>
  requestVoiceEnvironment({
    group: "cloudTtsCatalog",
    prepared,
    method: "POST",
    canSend,
    path: (urls) => urls.updateConfiguration(),
    run: ({ client, headers }) =>
      client.updateConfiguration({
        headers,
        payload: { provider, key: key === null ? null : Redacted.make(key) },
      }),
  });

const decodeError = Schema.decodeUnknownEffect(
  Schema.Union([
    EnvironmentHttpCommonError,
    CloudTtsError,
    CloudTtsRateLimitError,
    CloudTtsBodyTooLargeError,
    CloudTtsInputError,
    CloudTtsTimeoutError,
    CloudTtsUnavailableError,
  ]),
);

export const consumeCloudTtsCatalogAudio = (
  prepared: PreparedConnection,
  payload: CatalogSynthesis,
  signal: AbortSignal,
  canSend: () => boolean,
  append: (chunk: Uint8Array) => Promise<void>,
) =>
  requestVoiceEnvironment({
    group: "cloudTtsCatalog",
    prepared,
    method: "POST",
    timeoutMs: CLOUD_TTS_TIMEOUT_MS + 5_000,
    canSend,
    path: (urls) => urls.synthesize(),
    run: Effect.fn("clientRuntime.cloudTtsCatalog.consumeAudio")(function* ({ client, headers }) {
      const response = yield* client.synthesize({
        headers,
        payload,
        responseMode: "response-only",
      });
      if (response.status !== 200) {
        const error = yield* response.json.pipe(
          Effect.flatMap(decodeError),
          Effect.orElseSucceed(() => new CloudTtsUnavailableError()),
        );
        return yield* error;
      }
      const mediaType = response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
      if (mediaType !== (payload.provider === "gemini" ? "audio/wav" : "audio/mpeg"))
        return yield* new CloudTtsUnavailableError();
      let length = 0;
      yield* Stream.runForEach(response.stream, (chunk) => {
        if (chunk.byteLength === 0) return Effect.void;
        length += chunk.byteLength;
        if (length > CLOUD_TTS_MP3_MAX_BYTES) return Effect.fail(new CloudTtsUnavailableError());
        return Effect.tryPromise({
          try: () => {
            signal.throwIfAborted();
            if (!canSend()) throw new CloudTtsError({ reason: "configuration-changed" });
            return append(chunk);
          },
          catch: () => new CloudTtsUnavailableError(),
        });
      });
      if (length === 0) return yield* new CloudTtsUnavailableError();
    }),
  });
