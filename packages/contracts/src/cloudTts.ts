import * as Schema from "effect/Schema";
import { CloudSpeechApiKey } from "./speech.ts";

export const CloudTtsVoiceId = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[A-Za-z0-9_-]+$/),
);

export const CloudTtsProvider = Schema.Literal("elevenlabs");
export const CloudTtsConfiguration = Schema.Struct({
  provider: CloudTtsProvider,
  voiceId: Schema.NullOr(CloudTtsVoiceId),
  configured: Schema.Boolean,
});
export type CloudTtsConfiguration = typeof CloudTtsConfiguration.Type;

export const CloudTtsConfigurationUpdate = Schema.Struct({
  voiceId: Schema.optionalKey(CloudTtsVoiceId),
  key: Schema.optionalKey(Schema.NullOr(Schema.RedactedFromValue(CloudSpeechApiKey))),
});
export type CloudTtsConfigurationUpdate = typeof CloudTtsConfigurationUpdate.Type;

const MAX_TTS_CHARACTERS = 5_000;
export const CloudTtsText = Schema.String.check(
  Schema.isMaxLength(MAX_TTS_CHARACTERS * 2),
  Schema.makeFilter((text) => {
    let length = 0;
    for (const _character of text) {
      if (++length > MAX_TTS_CHARACTERS) return "Text exceeds the synthesis limit.";
    }
    return text.trim().length > 0 || "Text is required.";
  }),
);
export const CloudTtsSynthesisRequest = Schema.Struct({ text: CloudTtsText });
export const CloudTtsStreamRequest = Schema.Struct({
  text: CloudTtsText,
  requestId: Schema.String.check(Schema.isUUID()),
  provider: CloudTtsProvider,
  voiceId: CloudTtsVoiceId,
});
export type CloudTtsStreamRequest = typeof CloudTtsStreamRequest.Type;
export const CLOUD_TTS_MP3_MAX_BYTES = 16 * 1024 * 1024;

export class CloudTtsInputError extends Schema.TaggedError<CloudTtsInputError>()(
  "CloudTtsInputError",
  {},
  { httpApiStatus: 400 },
) {}

export class CloudTtsBodyTooLargeError extends Schema.TaggedError<CloudTtsBodyTooLargeError>()(
  "CloudTtsBodyTooLargeError",
  {},
  { httpApiStatus: 413 },
) {}

export class CloudTtsError extends Schema.TaggedError<CloudTtsError>()(
  "CloudTtsError",
  {
    reason: Schema.Literals([
      "missing-configuration",
      "configuration-changed",
      "unreadable-key",
      "rejected-key",
    ]),
  },
  { httpApiStatus: 422 },
) {}

export class CloudTtsRateLimitError extends Schema.TaggedError<CloudTtsRateLimitError>()(
  "CloudTtsRateLimitError",
  { retryAfterMillis: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))) },
  { httpApiStatus: 429 },
) {}

export class CloudTtsUnavailableError extends Schema.TaggedError<CloudTtsUnavailableError>()(
  "CloudTtsUnavailableError",
  {},
  { httpApiStatus: 502 },
) {}

export class CloudTtsTimeoutError extends Schema.TaggedError<CloudTtsTimeoutError>()(
  "CloudTtsTimeoutError",
  {},
  { httpApiStatus: 504 },
) {}

export const CLOUD_TTS_TIMEOUT_MS = 60_000;
