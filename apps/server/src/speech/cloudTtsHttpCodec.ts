import {
  CloudTtsBodyTooLargeError,
  CloudTtsInputError,
  CloudTtsRateLimitError,
} from "@t3tools/contracts/cloudTts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

export const readTtsJson = Effect.fn("ttsHttp.readJson")(function* <A>(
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

export const cloudTtsRateLimitResponse = (error: CloudTtsRateLimitError) =>
  HttpServerResponse.schemaJson(CloudTtsRateLimitError)(error, {
    status: 429,
    headers: {
      "cache-control": "no-store",
      ...(error.retryAfterMillis === undefined
        ? {}
        : { "retry-after": String(Math.ceil(error.retryAfterMillis / 1000)) }),
    },
  }).pipe(Effect.orDie);
