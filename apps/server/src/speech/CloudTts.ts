import {
  CLOUD_TTS_TIMEOUT_MS,
  CloudSpeechApiKey,
  CloudTtsError,
  CloudTtsInputError,
  CloudTtsRateLimitError,
  CloudTtsText,
  CloudTtsTimeoutError,
  CloudTtsUnavailableError,
  SettingsSecretValue,
  isSecretReference,
  type CloudTtsConfiguration,
  type CloudTtsConfigurationUpdate,
  type ServerSettings,
  type ServerSettingsError,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import { ServerSettingsService } from "../serverSettings.ts";

const ENDPOINT = "https://api.elevenlabs.io/v1/text-to-speech";
const MP3_LIMIT = 16 * 1024 * 1024;
const isApiKey = Schema.is(CloudSpeechApiKey);
const isText = Schema.is(CloudTtsText);
const sameCredential = Schema.toEquivalence(SettingsSecretValue);

type SynthesisError =
  | CloudTtsInputError
  | CloudTtsError
  | CloudTtsRateLimitError
  | CloudTtsUnavailableError
  | CloudTtsTimeoutError;

export class CloudTts extends Context.Service<
  CloudTts,
  {
    readonly configuration: Effect.Effect<CloudTtsConfiguration, ServerSettingsError>;
    readonly updateConfiguration: (
      update: CloudTtsConfigurationUpdate,
    ) => Effect.Effect<CloudTtsConfiguration, ServerSettingsError>;
    readonly synthesize: (text: string) => Effect.Effect<Uint8Array, SynthesisError>;
  }
>()("t3/speech/CloudTts") {}

function configuration(settings: ServerSettings["cloudTts"]): CloudTtsConfiguration {
  return {
    provider: settings.provider,
    voiceId: settings.voiceId,
    configured: settings.voiceId !== null && Boolean(settings.key),
  };
}

function retryAfterMillis(value: string | undefined, now: number): number | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  const delay = /^\d+$/.test(trimmed) ? Number(trimmed) * 1000 : Date.parse(trimmed) - now;
  return Number.isSafeInteger(delay) ? Math.min(Math.max(0, delay), 15 * 60_000) : undefined;
}

const readMp3 = Effect.fn("CloudTts.readMp3")(function* (
  response: HttpClientResponse.HttpClientResponse,
) {
  const unavailable = () => new CloudTtsUnavailableError();
  if (response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "audio/mpeg") {
    return yield* unavailable();
  }
  const contentLength = response.headers["content-length"];
  const declared = contentLength === undefined ? undefined : Number(contentLength);
  if (
    declared !== undefined &&
    (!Number.isSafeInteger(declared) || declared <= 0 || declared > MP3_LIMIT)
  ) {
    return yield* unavailable();
  }

  let audio = new Uint8Array(0);
  let length = 0;
  yield* Stream.runForEach(response.stream, (chunk) =>
    Effect.suspend(() => {
      const nextLength = length + chunk.byteLength;
      if (nextLength > MP3_LIMIT) return Effect.fail(unavailable());
      if (nextLength > audio.byteLength) {
        const grown = new Uint8Array(
          Math.min(MP3_LIMIT, Math.max(nextLength, audio.length * 2, 8192)),
        );
        grown.set(audio);
        audio = grown;
      }
      audio.set(chunk, length);
      length = nextLength;
      return Effect.void;
    }),
  ).pipe(Effect.mapError(unavailable));

  const encoding = response.headers["content-encoding"];
  const identity = encoding === undefined || encoding.trim().toLowerCase() === "identity";
  if (length === 0 || (identity && declared !== undefined && length !== declared)) {
    return yield* unavailable();
  }
  return audio.subarray(0, length);
});

export function withCloudTtsDeadline<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return effect.pipe(
    Effect.timeoutOrElse({
      duration: CLOUD_TTS_TIMEOUT_MS,
      orElse: () => Effect.fail(new CloudTtsTimeoutError()),
    }),
  );
}

export const layer = Layer.effect(
  CloudTts,
  Effect.gen(function* () {
    const settings = yield* ServerSettingsService;
    const resolver = yield* SecretResolver.SecretResolver;
    const http = HttpClient.withScope(yield* HttpClient.HttpClient);
    const saved = settings.getSettings.pipe(Effect.map((value) => value.cloudTts));

    const updateConfiguration = Effect.fn("CloudTts.updateConfiguration")(function* ({
      voiceId,
      key,
    }: CloudTtsConfigurationUpdate) {
      const updated = yield* settings.updateSettings({
        cloudTts: {
          ...(voiceId === undefined ? {} : { voiceId }),
          ...(key === undefined ? {} : { key: key === null ? "" : Redacted.value(key) }),
        },
      });
      return configuration(updated.cloudTts);
    });

    const synthesize = Effect.fn("CloudTts.synthesize")(
      function* (text: string) {
        if (!isText(text)) return yield* new CloudTtsInputError();
        const { voiceId, key: source } = yield* saved.pipe(
          // oxlint-disable-next-line t3code/require-error-cause -- Settings failures can contain a saved credential.
          Effect.mapError(() => new CloudTtsUnavailableError()),
        );
        if (voiceId === null || !source) {
          return yield* new CloudTtsError({ reason: "missing-configuration" });
        }
        if (isSecretReference(source)) yield* resolver.invalidate([source]);
        const unreadable = () => new CloudTtsError({ reason: "unreadable-key" });
        const apiKey = yield* requireSettingsSecret(resolver, source).pipe(
          Effect.mapError(unreadable),
        );
        if (!isApiKey(apiKey)) return yield* unreadable();

        const current = yield* saved.pipe(
          // oxlint-disable-next-line t3code/require-error-cause -- Settings failures can contain a saved credential.
          Effect.mapError(() => new CloudTtsUnavailableError()),
        );
        if (current.voiceId !== voiceId || !sameCredential(current.key, source)) {
          return yield* new CloudTtsError({ reason: "configuration-changed" });
        }

        const request = HttpClientRequest.post(
          `${ENDPOINT}/${voiceId}?output_format=mp3_44100_128`,
        ).pipe(
          HttpClientRequest.setHeaders({
            "xi-api-key": apiKey,
            accept: "audio/mpeg",
            "accept-encoding": "identity",
          }),
          HttpClientRequest.bodyJsonUnsafe({ text, model_id: "eleven_v3" }),
        );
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
          const delay = retryAfterMillis(
            response.headers["retry-after"],
            yield* Clock.currentTimeMillis,
          );
          return yield* new CloudTtsRateLimitError(
            delay === undefined ? {} : { retryAfterMillis: delay },
          );
        }
        if (response.status !== 200) return yield* new CloudTtsUnavailableError();
        return yield* readMp3(response);
      },
      (effect) => withCloudTtsDeadline(Effect.scoped(effect)),
    );

    return CloudTts.of({
      configuration: saved.pipe(Effect.map(configuration)),
      updateConfiguration,
      synthesize,
    });
  }),
);
