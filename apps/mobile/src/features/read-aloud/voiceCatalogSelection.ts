import {
  DEFAULT_READ_ALOUD_SETTINGS,
  SPEECH_SYNTHESIS_MAX_TEXT,
} from "@t3tools/contracts/readAloud";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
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
/** Voices that replace their environment's for one project. */
export const ProjectVoiceSelections = Schema.Record(
  EnvironmentId,
  Schema.Record(ProjectId, VoiceCatalogSelection),
);
export type ProjectVoiceSelections = typeof ProjectVoiceSelections.Type;
export interface VoiceSelectionPreferences {
  readonly voiceCatalogSelections?: VoiceCatalogSelections;
  readonly projectVoiceSelections?: ProjectVoiceSelections;
}

export type CatalogVoice = {
  readonly provider: "elevenlabs" | "gemini";
  readonly credential: "tts" | "legacy-speech";
  readonly voiceId: string;
};

export type MobileReadAloudSettings = ReadAloudSettings & {
  readonly catalogVoice?: CatalogVoice;
  readonly legacyServerVoice?: string;
  readonly projectId?: ProjectId;
};

export function playbackTextLimit(settings: MobileReadAloudSettings) {
  if (settings.catalogVoice || settings.legacyServerVoice) return 5_000;
  return settings.provider === "system" ? undefined : SPEECH_SYNTHESIS_MAX_TEXT;
}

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

export function projectVoice(
  preferences: VoiceSelectionPreferences | undefined,
  environmentId: EnvironmentId | null,
  projectId: ProjectId | null | undefined,
) {
  const voices = preferences?.projectVoiceSelections;
  if (!voices || !environmentId || !projectId || !Object.hasOwn(voices, environmentId))
    return undefined;
  const projects = voices[environmentId]!;
  return Object.hasOwn(projects, projectId) ? projects[projectId] : undefined;
}

export function voiceSelection(
  preferences: VoiceSelectionPreferences | undefined,
  environmentId: EnvironmentId | null,
  projectId: ProjectId | null | undefined,
) {
  return (
    projectVoice(preferences, environmentId, projectId) ??
    selectionForEnvironment(preferences?.voiceCatalogSelections, environmentId)
  );
}

/** `null` returns the project to its environment's voice. Projects gone from `existing` drop out. */
export function withProjectVoice(
  voices: ProjectVoiceSelections | undefined,
  environmentId: EnvironmentId,
  projectId: ProjectId,
  selection: VoiceCatalogSelection | null,
  existing?: ReadonlySet<ProjectId>,
): ProjectVoiceSelections {
  const projects = Object.entries(voices?.[environmentId] ?? {}).filter(([id]) => {
    const project = ProjectId.make(id);
    return project !== projectId && (existing === undefined || existing.has(project));
  });
  if (selection) projects.push([projectId, selection]);
  return { ...voices, [environmentId]: Object.fromEntries(projects) };
}

export function playbackSettings(
  environmentId: EnvironmentId,
  legacy: ReadAloudSettings | undefined,
  selection?: VoiceCatalogSelection,
  serverVoice?: string | null,
  options?: PlaybackOptions,
): MobileReadAloudSettings {
  const base = legacy ?? DEFAULT_READ_ALOUD_SETTINGS;
  const settings = options ? { ...base, ...playbackOptions(options) } : base;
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

export function serverSelection(
  voice: string | null | undefined,
): VoiceCatalogSelection | undefined {
  return voice ? { provider: "elevenlabs", credential: "tts", voice, model: "" } : undefined;
}

export function inheritedSelection(
  environmentId: EnvironmentId,
  legacy: ReadAloudSettings | undefined,
  serverVoice: string | null | undefined,
): VoiceCatalogSelection | undefined {
  if (!legacy) return serverSelection(serverVoice);
  if (
    legacy.environmentId &&
    legacy.environmentId !== environmentId &&
    legacy.provider !== "system" &&
    legacy.provider !== "off"
  )
    return undefined;
  const { provider, model, voice } = legacy;
  return provider === "elevenlabs"
    ? { provider, model, voice, credential: "legacy-speech" }
    : { provider, model, voice };
}

export function messageVoiceConflict(
  legacy: ReadAloudSettings | undefined,
  selection: VoiceCatalogSelection | undefined,
  voice: string | null | undefined,
) {
  if (selection || legacy?.provider !== "system" || !voice) return undefined;
  return {
    server: serverSelection(voice)!,
    device: { provider: "system", model: legacy.model, voice: legacy.voice } as const,
  };
}

export const PlaybackOptions = Schema.Struct({
  speed: Schema.Number.check(Schema.isBetween({ minimum: 0.7, maximum: 1.5 })),
  skipCodeBlocks: Schema.Boolean,
  backgroundPlayback: Schema.Boolean,
});
export type PlaybackOptions = typeof PlaybackOptions.Type;

export function playbackOptions({ speed, skipCodeBlocks, backgroundPlayback }: PlaybackOptions) {
  return { speed, skipCodeBlocks, backgroundPlayback };
}
