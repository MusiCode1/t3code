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
import type { CloudTtsStreamRequest } from "@t3tools/contracts/cloudTts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Redacted from "effect/Redacted";
import type { PreparedConnection } from "../connection/model.ts";
import { requestVoiceEnvironment } from "./environment.ts";

export const getCloudTtsConfiguration = (prepared: PreparedConnection) =>
  requestVoiceEnvironment({
    group: "cloudTts",
    prepared,
    method: "GET",
    path: (urls) => urls.configuration(),
    run: ({ client, headers }) => client.configuration({ headers }),
  });

export const updateCloudTtsConfiguration = (
  prepared: PreparedConnection,
  { voiceId, key }: { readonly voiceId?: string; readonly key?: string | null },
) =>
  requestVoiceEnvironment({
    group: "cloudTts",
    prepared,
    method: "POST",
    path: (urls) => urls.updateConfiguration(),
    run: ({ client, headers }) =>
      client.updateConfiguration({
        headers,
        payload: {
          ...(voiceId === undefined ? {} : { voiceId }),
          ...(key === undefined ? {} : { key: key === null ? null : Redacted.make(key) }),
        },
      }),
  });

export const synthesizeCloudTts = (
  prepared: PreparedConnection,
  text: string,
  canSend?: () => boolean,
) =>
  requestVoiceEnvironment({
    group: "cloudTts",
    prepared,
    method: "POST",
    timeoutMs: CLOUD_TTS_TIMEOUT_MS + 5_000,
    ...(canSend === undefined ? {} : { canSend }),
    path: (urls) => urls.synthesize(),
    run: ({ client, headers }) => client.synthesize({ headers, payload: { text } }),
  });

const decodeStreamError = Schema.decodeUnknownEffect(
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

export const consumeCloudTtsStream = (
  prepared: PreparedConnection,
  input: CloudTtsStreamRequest,
  signal: AbortSignal,
  canSend: () => boolean,
  append: (chunk: Uint8Array) => Promise<void>,
) =>
  requestVoiceEnvironment({
    group: "cloudTts",
    prepared,
    method: "POST",
    timeoutMs: CLOUD_TTS_TIMEOUT_MS + 5_000,
    canSend,
    path: (urls) => urls.streamSynthesis(),
    run: Effect.fn("clientRuntime.cloudTts.consumeStream")(function* ({ client, headers }) {
      const response = yield* client.streamSynthesis({
        headers,
        payload: input,
        responseMode: "response-only",
      });
      if (response.status !== 200) {
        const error = yield* response.json.pipe(
          Effect.flatMap(decodeStreamError),
          Effect.orElseSucceed(() => new CloudTtsUnavailableError()),
        );
        return yield* error;
      }
      if (response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "audio/mpeg")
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
