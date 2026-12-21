import * as Schema from "effect/Schema";
import { CloudTtsStreamRequest, CloudTtsVoiceId } from "./cloudTts.ts";
import { CloudSpeechApiKey } from "./speech.ts";

export const CloudTtsCatalogProvider = Schema.Literals(["elevenlabs", "gemini"]);
export type CloudTtsCatalogProvider = typeof CloudTtsCatalogProvider.Type;

export const CloudTtsCatalogCredential = Schema.Literals(["tts", "legacy-speech"]);
export type CloudTtsCatalogCredential = typeof CloudTtsCatalogCredential.Type;

const credentialSelection = {
  provider: CloudTtsCatalogProvider,
  credential: CloudTtsCatalogCredential,
};

export const CloudTtsCatalogQuery = Schema.Struct(credentialSelection);
export type CloudTtsCatalogQuery = typeof CloudTtsCatalogQuery.Type;

export const CloudTtsCatalogSynthesisRequest = Schema.Struct({
  ...credentialSelection,
  voiceId: CloudTtsVoiceId,
  text: CloudTtsStreamRequest.fields.text,
  requestId: CloudTtsStreamRequest.fields.requestId,
});
export type CloudTtsCatalogSynthesisRequest = typeof CloudTtsCatalogSynthesisRequest.Type;

export const CloudTtsCatalogVoice = Schema.Struct({
  id: CloudTtsVoiceId,
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
});
export type CloudTtsCatalogVoice = typeof CloudTtsCatalogVoice.Type;

export const CloudTtsCatalog = Schema.Struct({
  voices: Schema.Array(CloudTtsCatalogVoice),
  configured: Schema.Boolean,
});
export type CloudTtsCatalog = typeof CloudTtsCatalog.Type;

export const CloudTtsCatalogConfigurationUpdate = Schema.Struct({
  provider: CloudTtsCatalogProvider,
  key: Schema.NullOr(Schema.RedactedFromValue(CloudSpeechApiKey)),
});
export type CloudTtsCatalogConfigurationUpdate = typeof CloudTtsCatalogConfigurationUpdate.Type;

export const CloudTtsCatalogConfiguration = Schema.Struct({ configured: Schema.Boolean });
export type CloudTtsCatalogConfiguration = typeof CloudTtsCatalogConfiguration.Type;
