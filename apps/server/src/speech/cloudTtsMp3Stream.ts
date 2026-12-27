import {
  CLOUD_TTS_MP3_MAX_BYTES,
  CloudTtsTimeoutError,
  CloudTtsUnavailableError,
} from "@t3tools/contracts/cloudTts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

export const cloudTtsMp3Stream = Effect.fn("CloudTts.mp3Stream")(function* (
  response: HttpClientResponse.HttpClientResponse,
  deadline?: number,
) {
  const unavailable = () => new CloudTtsUnavailableError();
  const lengthHeader = response.headers["content-length"];
  const declared = lengthHeader === undefined ? undefined : Number(lengthHeader);
  const identity =
    (response.headers["content-encoding"] ?? "identity").trim().toLowerCase() === "identity";
  if (
    response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "audio/mpeg" ||
    (declared !== undefined &&
      (!Number.isSafeInteger(declared) || declared <= 0 || declared > CLOUD_TTS_MP3_MAX_BYTES))
  )
    return yield* unavailable();

  const audio = Stream.suspend(() => {
    let length = 0;
    return response.stream.pipe(
      Stream.mapError(unavailable),
      Stream.filter((chunk) => chunk.byteLength > 0),
      Stream.mapEffect((chunk) => {
        length += chunk.byteLength;
        return length > CLOUD_TTS_MP3_MAX_BYTES ||
          (identity && declared !== undefined && length > declared)
          ? Effect.fail(unavailable())
          : Effect.succeed(chunk);
      }),
      Stream.concat(
        Stream.fromEffect(
          Effect.suspend(() =>
            length === 0 || (identity && declared !== undefined && length !== declared)
              ? Effect.fail(unavailable())
              : Effect.void,
          ),
        ).pipe(Stream.drain),
      ),
    );
  });

  return deadline === undefined
    ? audio
    : audio.pipe(
        Stream.interruptWhen(
          Clock.currentTimeMillis.pipe(
            Effect.flatMap((now) => Effect.sleep(Math.max(0, deadline - now))),
            Effect.andThen(Effect.fail(new CloudTtsTimeoutError())),
          ),
        ),
      );
});
