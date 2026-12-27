import {
  CloudTtsError,
  CloudTtsRateLimitError,
  CloudTtsUnavailableError,
} from "@t3tools/contracts/cloudTts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

export type ScopedTtsHttpClient = HttpClient.HttpClient.With<
  HttpClientError.HttpClientError,
  Scope.Scope
>;

export function elevenLabsTtsRequest(
  apiKey: string,
  voiceId: string,
  text: string,
  stream: boolean,
) {
  return HttpClientRequest.post(
    `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}${stream ? "/stream" : ""}?output_format=mp3_44100_128`,
  ).pipe(
    HttpClientRequest.setHeaders({
      "xi-api-key": apiKey,
      accept: "audio/mpeg",
      "accept-encoding": "identity",
    }),
    HttpClientRequest.bodyJsonUnsafe({ text, model_id: "eleven_v3" }),
  );
}

function retryAfterMillis(value: string | undefined, now: number): number | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  const delay = /^\d+$/.test(trimmed) ? Number(trimmed) * 1000 : Date.parse(trimmed) - now;
  return Number.isSafeInteger(delay) ? Math.min(Math.max(0, delay), 15 * 60_000) : undefined;
}

export const executeTtsProviderRequest = Effect.fn("CloudTts.executeProviderRequest")(function* (
  http: ScopedTtsHttpClient,
  request: HttpClientRequest.HttpClientRequest,
) {
  const response = yield* http.execute(request).pipe(
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    // oxlint-disable-next-line t3code/require-error-cause -- The HTTP cause can contain the API key and text.
    Effect.mapError(() => new CloudTtsUnavailableError()),
  );
  if (response.status === 401 || response.status === 403) {
    return yield* new CloudTtsError({ reason: "rejected-key" });
  }
  if (response.status === 429) {
    const delay = retryAfterMillis(response.headers["retry-after"], yield* Clock.currentTimeMillis);
    return yield* new CloudTtsRateLimitError(
      delay === undefined ? {} : { retryAfterMillis: delay },
    );
  }
  if (response.status !== 200) return yield* new CloudTtsUnavailableError();
  return response;
});
