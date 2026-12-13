import {
  CloudTtsBodyTooLargeError,
  CloudTtsError,
  CloudTtsInputError,
  CloudTtsRateLimitError,
  CloudTtsTimeoutError,
  CloudTtsUnavailableError,
} from "@t3tools/contracts";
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

export function validateReadAloudMp3(bytes: Uint8Array): void {
  if (bytes.length < 4 || bytes.length > 16 * 1024 * 1024) throw new ReadAloudFailure("audio");
  let offset = 0;
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    if (bytes.length < 10 || bytes.slice(6, 10).some((byte) => byte > 127))
      throw new ReadAloudFailure("audio");
    offset = 10 + (bytes[6]! << 21) + (bytes[7]! << 14) + (bytes[8]! << 7) + bytes[9]!;
  }
  // Validate a Layer III frame header; the native decoder validates the complete recording.
  for (let index = offset; index + 3 < Math.min(bytes.length, offset + 4096); index++) {
    const second = bytes[index + 1]!;
    const third = bytes[index + 2]!;
    if (
      bytes[index] === 255 &&
      (second & 0xe0) === 0xe0 &&
      (second & 0x18) !== 0x08 &&
      (second & 0x06) === 0x02 &&
      (third & 0xf0) !== 0 &&
      (third & 0xf0) !== 0xf0 &&
      (third & 0x0c) !== 0x0c
    )
      return;
  }
  throw new ReadAloudFailure("audio");
}
