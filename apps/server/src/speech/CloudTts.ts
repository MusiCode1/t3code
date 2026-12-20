import {
  CLOUD_TTS_MP3_MAX_BYTES,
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
  type CloudTtsStreamRequest,
  type ServerSettings,
  type ServerSettingsError,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type * as Scope from "effect/Scope";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import { ServerSettingsService } from "../serverSettings.ts";

import { createCloudTtsRequestAdmission } from "./cloudTtsRequestAdmission.ts";
import { cloudTtsMp3Stream } from "./cloudTtsMp3Stream.ts";

const ENDPOINT = "https://api.elevenlabs.io/v1/text-to-speech";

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
    readonly stream: (
      request: CloudTtsStreamRequest,
    ) => Effect.Effect<Stream.Stream<Uint8Array, SynthesisError>, SynthesisError, Scope.Scope>;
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

const collectMp3 = Stream.runFold(
  () => ({ bytes: new Uint8Array(0), length: 0 }),
  (state, chunk: Uint8Array) => {
    const nextLength = state.length + chunk.byteLength;
    if (nextLength > state.bytes.byteLength) {
      const grown = new Uint8Array(
        Math.min(CLOUD_TTS_MP3_MAX_BYTES, Math.max(nextLength, state.bytes.length * 2, 8192)),
      );
      grown.set(state.bytes);
      state.bytes = grown;
    }
    state.bytes.set(chunk, state.length);
    state.length = nextLength;
    return state;
  },
);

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
    const admit = createCloudTtsRequestAdmission();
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

    const requestAudio = Effect.fn("CloudTts.requestAudio")(function* (
      text: string,
      expected?: CloudTtsStreamRequest,
    ) {
      const deadline = expected
        ? (yield* Clock.currentTimeMillis) + CLOUD_TTS_TIMEOUT_MS
        : undefined;
      if (!isText(text)) return yield* new CloudTtsInputError();
      const changes = expected ? yield* settings.subscribeChanges : undefined;
      const {
        provider,
        voiceId,
        key: source,
      } = yield* saved.pipe(
        // oxlint-disable-next-line t3code/require-error-cause -- Settings failures can contain a saved credential.
        Effect.mapError(() => new CloudTtsUnavailableError()),
      );
      if (expected && (provider !== expected.provider || voiceId !== expected.voiceId)) {
        return yield* new CloudTtsError({ reason: "configuration-changed" });
      }
      if (voiceId === null || !source) {
        return yield* new CloudTtsError({ reason: "missing-configuration" });
      }
      const matches = (current: ServerSettings["cloudTts"]) =>
        current.provider === provider &&
        current.voiceId === voiceId &&
        sameCredential(current.key, source);
      const changed = new CloudTtsError({ reason: "configuration-changed" });
      const invalidated = changes ? yield* Deferred.make<never, CloudTtsError>() : undefined;
      if (changes && invalidated) {
        yield* changes.pipe(
          Stream.filter((next) => !matches(next.cloudTts)),
          Stream.take(1),
          Stream.runForEach(() => Deferred.fail(invalidated, changed)),
          Effect.forkScoped,
        );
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
      if (!matches(current)) return yield* changed;
      if (expected) yield* admit(expected.requestId);

      const request = HttpClientRequest.post(
        `${ENDPOINT}/${voiceId}${expected ? "/stream" : ""}?output_format=mp3_44100_128`,
      ).pipe(
        HttpClientRequest.setHeaders({
          "xi-api-key": apiKey,
          accept: "audio/mpeg",
          "accept-encoding": "identity",
        }),
        HttpClientRequest.bodyJsonUnsafe({ text, model_id: "eleven_v3" }),
      );
      const fetchAudio = http.execute(request).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        // oxlint-disable-next-line t3code/require-error-cause -- The HTTP cause can contain the API key and text.
        Effect.mapError(() => new CloudTtsUnavailableError()),
      );
      const response = yield* invalidated
        ? Effect.raceFirst(Deferred.await(invalidated), fetchAudio)
        : fetchAudio;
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
      const audio = yield* cloudTtsMp3Stream(response, deadline);
      return invalidated ? audio.pipe(Stream.interruptWhen(Deferred.await(invalidated))) : audio;
    }, withCloudTtsDeadline);

    return CloudTts.of({
      configuration: saved.pipe(Effect.map(configuration)),
      updateConfiguration,
      synthesize: Effect.fn("CloudTts.synthesize")((text: string) =>
        withCloudTtsDeadline(
          Effect.scoped(
            requestAudio(text).pipe(
              Effect.flatMap(collectMp3),
              Effect.map(({ bytes, length }) => bytes.subarray(0, length)),
            ),
          ),
        ),
      ),
      stream: Effect.fn("CloudTts.stream")((request: CloudTtsStreamRequest) =>
        requestAudio(request.text, request),
      ),
    });
  }),
);
