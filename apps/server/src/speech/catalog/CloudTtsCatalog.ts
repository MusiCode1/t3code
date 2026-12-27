import {
  CLOUD_TTS_TIMEOUT_MS,
  CloudTtsError,
  CloudTtsInputError,
  CloudTtsUnavailableError,
} from "@t3tools/contracts/cloudTts";
import { CloudSpeechApiKey } from "@t3tools/contracts/speech";
import { SettingsSecretValue, isSecretReference } from "@t3tools/contracts/settingsSecretValue";
import type {
  CloudTtsCatalogConfigurationUpdate,
  CloudTtsCatalogQuery,
  CloudTtsCatalogSynthesisRequest,
} from "@t3tools/contracts/cloudTtsCatalog";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import { ServerSettingsService } from "../../serverSettings.ts";
import { withCloudTtsDeadline } from "../CloudTts.ts";
import { cloudTtsMp3Stream } from "../cloudTtsMp3Stream.ts";
import { elevenLabsTtsRequest, executeTtsProviderRequest } from "../cloudTtsProviderHttp.ts";
import { createCloudTtsRequestAdmission } from "../cloudTtsRequestAdmission.ts";
import { listElevenLabsVoices, synthesizeGemini } from "./catalogProviders.ts";
import { geminiVoices } from "./geminiVoices.ts";

const sameCredential = Schema.toEquivalence(SettingsSecretValue);
const isApiKey = Schema.is(CloudSpeechApiKey);

function selectedCredential(
  { provider, credential }: CloudTtsCatalogQuery,
  settings: ServerSettings,
): SettingsSecretValue {
  if (provider === "gemini") return settings.cloudTts.geminiKey ?? "";
  return credential === "legacy-speech"
    ? settings.cloudSpeechCredentials.elevenlabs
    : settings.cloudTts.key;
}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettingsService;
  const resolver = yield* SecretResolver.SecretResolver;
  const http = HttpClient.withScope(yield* HttpClient.HttpClient);
  const admit = createCloudTtsRequestAdmission();
  const readSettings = settings.getSettings.pipe(
    // oxlint-disable-next-line t3code/require-error-cause -- Settings failures can contain a saved credential.
    Effect.mapError(() => new CloudTtsUnavailableError()),
  );

  const loadCredential = Effect.fn("CloudTtsCatalog.loadCredential")(function* (
    selection: CloudTtsCatalogQuery,
  ) {
    if (selection.provider === "gemini" && selection.credential !== "tts") {
      return yield* new CloudTtsInputError();
    }
    const changes = yield* settings.subscribeChanges;
    const source = selectedCredential(selection, yield* readSettings);
    if (!source) return null;

    const matches = (current: ServerSettings) =>
      sameCredential(source, selectedCredential(selection, current));
    const changed = new CloudTtsError({ reason: "configuration-changed" });
    const invalidated = yield* Deferred.make<never, CloudTtsError>();
    yield* changes.pipe(
      Stream.filter((current) => !matches(current)),
      Stream.take(1),
      Stream.runForEach(() => Deferred.fail(invalidated, changed)),
      Effect.forkScoped,
    );

    const apiKey = isSecretReference(source)
      ? yield* Effect.raceFirst(
          Deferred.await(invalidated),
          resolver.read([source], { fresh: true }),
        ).pipe(Effect.map(([value]) => value))
      : source;
    if (!matches(yield* readSettings)) return yield* changed;
    if (!isApiKey(apiKey)) return yield* new CloudTtsError({ reason: "unreadable-key" });
    return { apiKey, changed: Deferred.await(invalidated) };
  });

  const list = Effect.fn("CloudTtsCatalog.list")(
    function* (selection: CloudTtsCatalogQuery) {
      const credential = yield* loadCredential(selection);
      if (!credential) return { configured: false, voices: [] };
      if (selection.provider === "gemini") return { configured: true, voices: geminiVoices };
      const voices = yield* Effect.raceFirst(
        credential.changed,
        listElevenLabsVoices(http, credential.apiKey),
      );
      return { configured: true, voices };
    },
    Effect.scoped,
    withCloudTtsDeadline,
  );

  const updateConfiguration = Effect.fn("CloudTtsCatalog.updateConfiguration")(function* ({
    provider,
    key,
  }: CloudTtsCatalogConfigurationUpdate) {
    const value = key === null ? "" : Redacted.value(key);
    const updated = yield* settings.updateSettings({
      cloudTts: provider === "gemini" ? { geminiKey: value } : { key: value },
    });
    return { configured: Boolean(selectedCredential({ provider, credential: "tts" }, updated)) };
  });

  const synthesize = Effect.fn("CloudTtsCatalog.synthesize")(function* (
    input: CloudTtsCatalogSynthesisRequest,
  ) {
    const deadline = (yield* Clock.currentTimeMillis) + CLOUD_TTS_TIMEOUT_MS;
    if (input.provider === "gemini" && !geminiVoices.some((voice) => voice.id === input.voiceId)) {
      return yield* new CloudTtsInputError();
    }

    const credential = yield* loadCredential(input);
    if (!credential) return yield* new CloudTtsError({ reason: "missing-configuration" });
    yield* admit(input.requestId);

    if (input.provider === "gemini") {
      const wav = yield* Effect.raceFirst(
        credential.changed,
        synthesizeGemini(http, credential.apiKey, input.voiceId, input.text).pipe(Effect.scoped),
      );
      return { kind: "wav", audio: wav } as const;
    }

    const response = yield* Effect.raceFirst(
      credential.changed,
      executeTtsProviderRequest(
        http,
        elevenLabsTtsRequest(credential.apiKey, input.voiceId, input.text, true),
      ),
    );
    const mp3 = yield* cloudTtsMp3Stream(response, deadline);
    return { kind: "mp3", audio: mp3.pipe(Stream.interruptWhen(credential.changed)) } as const;
  }, withCloudTtsDeadline);

  return { list, updateConfiguration, synthesize };
});

export class CloudTtsCatalog extends Context.Service<
  CloudTtsCatalog,
  Effect.Success<typeof make>
>()("t3/speech/catalog/CloudTtsCatalog") {}

export const layer = Layer.effect(CloudTtsCatalog, make);
