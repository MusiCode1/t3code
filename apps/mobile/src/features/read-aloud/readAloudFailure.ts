import {
  CloudTtsBodyTooLargeError,
  CloudTtsError,
  CloudTtsInputError,
  CloudTtsRateLimitError,
  CloudTtsTimeoutError,
  CloudTtsUnavailableError,
} from "@t3tools/contracts/cloudTts";
import { TtsRequestFailure } from "@t3tools/voice-kit/tts-request-failure";
import * as Schema from "effect/Schema";

export type ReadAloudFailureReason =
  | "authorization"
  | "configuration"
  | "rejected-key"
  | "input"
  | "timeout"
  | "failed"
  | "audio"
  | "cache";

export class ReadAloudFailure extends TtsRequestFailure {
  constructor(
    readonly detail: ReadAloudFailureReason,
    status?: number,
  ) {
    super(detail === "authorization" ? "authorization" : "failed", status);
  }
}

const rateLimit = Schema.is(CloudTtsRateLimitError);
const configuration = Schema.is(CloudTtsError);
const input = Schema.is(CloudTtsInputError);
const tooLarge = Schema.is(CloudTtsBodyTooLargeError);
const timeout = Schema.is(CloudTtsTimeoutError);
const unavailable = Schema.is(CloudTtsUnavailableError);

export function readAloudFailure(error: unknown, depth = 0): TtsRequestFailure {
  if (depth > 4) return new ReadAloudFailure("failed");
  if (error instanceof TtsRequestFailure) return error;
  if (rateLimit(error)) return new TtsRequestFailure("rate-limited", 429, error.retryAfterMillis);
  if (configuration(error))
    return new ReadAloudFailure(
      error.reason === "rejected-key" ? "rejected-key" : "configuration",
      422,
    );
  if (input(error)) return new ReadAloudFailure("input", 400);
  if (tooLarge(error)) return new ReadAloudFailure("input", 413);
  if (timeout(error)) return new ReadAloudFailure("timeout", 504);
  if (unavailable(error)) return new ReadAloudFailure("failed", 502);
  if (typeof error === "object" && error !== null && "_tag" in error) {
    switch (error._tag) {
      case "RemoteEnvironmentAuthFetchError":
        if ("cause" in error && error.cause !== error)
          return readAloudFailure(error.cause, depth + 1);
        break;
      case "EnvironmentAuthInvalidError":
      case "EnvironmentHttpUnauthorizedError":
      case "EnvironmentConnectApprovalPendingError":
        return new ReadAloudFailure("authorization", 401);
      case "EnvironmentScopeRequiredError":
      case "EnvironmentOperationForbiddenError":
      case "EnvironmentHttpForbiddenError":
        return new ReadAloudFailure("authorization", 403);
      case "RemoteEnvironmentAuthUndeclaredStatusError":
        if ("status" in error && typeof error.status === "number")
          return new ReadAloudFailure(
            error.status === 401 || error.status === 403 ? "authorization" : "failed",
            error.status,
          );
        break;
      case "RemoteEnvironmentAuthTimeoutError":
        return new ReadAloudFailure("timeout");
    }
  }
  return new ReadAloudFailure("failed");
}

const MPEG1_BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const MPEG2_BITRATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const SAMPLE_RATES = [44100, 48000, 32000];

export function validateReadAloudMp3(bytes: Uint8Array): void {
  if (bytes.length < 4 || bytes.length > 16 * 1024 * 1024) throw new ReadAloudFailure("audio");
  let offset = 0;
  const tagged = bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33;
  if (tagged) {
    if (bytes.length < 10 || bytes.slice(6, 10).some((byte) => byte > 127))
      throw new ReadAloudFailure("audio");
    offset = 10 + (bytes[6]! << 21) + (bytes[7]! << 14) + (bytes[8]! << 7) + bytes[9]!;
  }
  const end =
    bytes.length >= 128 &&
    bytes[bytes.length - 128] === 0x54 &&
    bytes[bytes.length - 127] === 0x41 &&
    bytes[bytes.length - 126] === 0x47
      ? bytes.length - 128
      : bytes.length;
  if (tagged && (bytes[5]! & 0x10) !== 0) offset += 10;
  let frames = 0;
  // Check complete Layer III frames before admission; decoding still belongs to the native player.
  while (offset < end) {
    const second = bytes[offset + 1] ?? 0;
    const third = bytes[offset + 2] ?? 0;
    const version = (second >> 3) & 3;
    const bitrateIndex = third >> 4;
    const sampleIndex = (third >> 2) & 3;
    if (
      offset + 4 > end ||
      bytes[offset] !== 255 ||
      (second & 0xe0) !== 0xe0 ||
      version === 1 ||
      (second & 6) !== 2 ||
      bitrateIndex === 0 ||
      bitrateIndex === 15 ||
      sampleIndex === 3
    )
      throw new ReadAloudFailure("audio");
    const rates = version === 3 ? MPEG1_BITRATES : MPEG2_BITRATES;
    const sampleRate = SAMPLE_RATES[sampleIndex]! / (version === 3 ? 1 : version === 2 ? 2 : 4);
    const length =
      Math.floor(((version === 3 ? 144000 : 72000) * rates[bitrateIndex]!) / sampleRate) +
      ((third >> 1) & 1);
    if (offset + length > end) throw new ReadAloudFailure("audio");
    offset += length;
    frames++;
  }
  if (frames === 0 || offset !== end) throw new ReadAloudFailure("audio");
}
