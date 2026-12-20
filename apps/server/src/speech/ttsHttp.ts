import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  CloudTtsBodyTooLargeError,
  CloudTtsConfiguration,
  CloudTtsConfigurationUpdate,
  CloudTtsInputError,
  CloudTtsRateLimitError,
  CloudTtsSynthesisRequest,
  CloudTtsStreamRequest,
  EnvironmentHttpApi,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import {
  annotateEnvironmentRequest,
  failEnvironmentInternal,
  requireEnvironmentScope,
} from "../auth/http.ts";
import { CloudTts, withCloudTtsDeadline } from "./CloudTts.ts";
import { MAX_VOICE_HTTP_BODY_BYTES } from "./bodyLimit.ts";

const readJson = Effect.fn("ttsHttp.readJson")(function* <A>(
  request: HttpServerRequest.HttpServerRequest,
  schema: Schema.Decoder<A>,
  maxBytes: number,
) {
  if (Number(request.headers["content-length"]) > maxBytes) {
    return yield* new CloudTtsBodyTooLargeError();
  }
  if (request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return yield* new CloudTtsInputError();
  }
  let bytes = 0;
  // Interrupting Node's request.json destroys the socket before a 504 can be sent.
  const body = yield* request.stream.pipe(
    Stream.mapError(() => new CloudTtsInputError()),
    Stream.mapEffect((chunk) => {
      bytes += chunk.byteLength;
      return bytes > maxBytes
        ? Effect.fail(new CloudTtsBodyTooLargeError())
        : Effect.succeed(chunk);
    }),
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (text, chunk) => text + chunk,
    ),
  );
  return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(body).pipe(
    // oxlint-disable-next-line t3code/require-error-cause -- Parse failures can retain credentials or text.
    Effect.mapError(() => new CloudTtsInputError()),
  );
});

export const ttsHttpApiLayer = HttpApiBuilder.group(EnvironmentHttpApi, "cloudTts", (handlers) =>
  Effect.gen(function* () {
    const cloud = yield* CloudTts;
    return handlers
      .handleRaw(
        "configuration",
        Effect.fnUntraced(function* ({ endpoint }) {
          yield* annotateEnvironmentRequest(endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const configuration = yield* cloud.configuration.pipe(
            Effect.catch(() => failEnvironmentInternal("internal_error")),
          );
          return yield* HttpServerResponse.schemaJson(CloudTtsConfiguration)(configuration, {
            headers: { "cache-control": "no-store" },
          }).pipe(Effect.orDie);
        }),
      )
      .handleRaw(
        "updateConfiguration",
        Effect.fnUntraced(function* ({ endpoint, request }) {
          yield* annotateEnvironmentRequest(endpoint.name);
          yield* requireEnvironmentScope(AuthSettingsWriteScope);
          const update = yield* readJson(request, CloudTtsConfigurationUpdate, 32 * 1024);
          return yield* cloud
            .updateConfiguration(update)
            .pipe(Effect.catch(() => failEnvironmentInternal("internal_error")));
        }),
      )
      .handleRaw(
        "synthesize",
        Effect.fnUntraced(
          function* ({ endpoint, request }) {
            yield* annotateEnvironmentRequest(endpoint.name);
            yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
            const { text } = yield* readJson(
              request,
              CloudTtsSynthesisRequest,
              MAX_VOICE_HTTP_BODY_BYTES,
            );
            const audio = yield* cloud.synthesize(text);
            return HttpServerResponse.uint8Array(audio, {
              contentType: "audio/mpeg",
              headers: { "cache-control": "no-store" },
            });
          },
          (effect) =>
            withCloudTtsDeadline(effect).pipe(
              Effect.catchTags({
                CloudTtsRateLimitError: (error) =>
                  HttpServerResponse.schemaJson(CloudTtsRateLimitError)(error, {
                    status: 429,
                    headers:
                      error.retryAfterMillis === undefined
                        ? { "cache-control": "no-store" }
                        : {
                            "cache-control": "no-store",
                            "retry-after": String(Math.ceil(error.retryAfterMillis / 1000)),
                          },
                  }).pipe(Effect.orDie),
              }),
            ),
        ),
      )
      .handleRaw(
        "streamSynthesis",
        Effect.fnUntraced(function* ({ endpoint, request }) {
          yield* annotateEnvironmentRequest(endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const input = yield* readJson(request, CloudTtsStreamRequest, MAX_VOICE_HTTP_BODY_BYTES);
          const audio = yield* cloud.stream(input);
          return HttpServerResponse.stream(audio, {
            contentType: "audio/mpeg",
            headers: { "cache-control": "no-store, no-transform", "x-accel-buffering": "no" },
          });
        }, withCloudTtsDeadline),
      );
  }),
);
