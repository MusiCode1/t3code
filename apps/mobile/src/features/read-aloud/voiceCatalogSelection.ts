import {
  DEFAULT_READ_ALOUD_SETTINGS,
  EnvironmentId,
  type ReadAloudSettings,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const selectionFields = {
  voice: Schema.String.check(Schema.isMaxLength(160)),
  model: Schema.String.check(Schema.isMaxLength(160)),
};

export const VoiceCatalogSelection = Schema.Union([
  Schema.Struct({
    ...selectionFields,
    provider: Schema.Literal("gemini"),
    credential: Schema.Literal("tts"),
  }),
  Schema.Struct({
    ...selectionFields,
    provider: Schema.Literal("elevenlabs"),
    credential: Schema.optionalKey(Schema.Literals(["tts", "legacy-speech"])),
  }),
  Schema.Struct({
    ...selectionFields,
    provider: Schema.Literals(["off", "system", "local", "xai", "openrouter"]),
  }),
]);
export type VoiceCatalogSelection = typeof VoiceCatalogSelection.Type;

export const VoiceCatalogSelections = Schema.Record(EnvironmentId, VoiceCatalogSelection);
export type VoiceCatalogSelections = typeof VoiceCatalogSelections.Type;
export type CatalogVoice = {
  readonly provider: "elevenlabs" | "gemini";
  readonly credential: "tts" | "legacy-speech";
  readonly voiceId: string;
};

export type MobileReadAloudSettings = ReadAloudSettings & {
  readonly catalogVoice?: CatalogVoice;
  readonly legacyServerVoice?: string;
};

export function catalogVoice(selection: VoiceCatalogSelection): CatalogVoice | undefined {
  if (
    (selection.provider !== "elevenlabs" && selection.provider !== "gemini") ||
    selection.credential === undefined
  )
    return undefined;
  return {
    provider: selection.provider,
    credential: selection.credential,
    voiceId: selection.voice,
  };
}

export function selectionForEnvironment(
  selections: VoiceCatalogSelections | undefined,
  environmentId: EnvironmentId | null,
) {
  return environmentId !== null && selections && Object.hasOwn(selections, environmentId)
    ? selections[environmentId]
    : undefined;
}

export function playbackSettings(
  environmentId: EnvironmentId,
  legacy: ReadAloudSettings | undefined,
  selection?: VoiceCatalogSelection,
  serverVoice?: string | null,
): MobileReadAloudSettings {
  const settings = legacy ?? DEFAULT_READ_ALOUD_SETTINGS;
  if (!selection) {
    if (legacy || !serverVoice) return settings;
    return { ...settings, environmentId, provider: "elevenlabs", legacyServerVoice: serverVoice };
  }
  const voice = catalogVoice(selection);
  return {
    ...settings,
    environmentId,
    provider: selection.provider === "gemini" ? "elevenlabs" : selection.provider,
    voice: selection.voice,
    model: selection.model,
    ...(voice ? { catalogVoice: voice } : {}),
  };
}
