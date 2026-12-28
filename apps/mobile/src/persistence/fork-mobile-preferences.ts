import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import * as Schema from "effect/Schema";
import {
  PlaybackOptions,
  ProjectVoiceSelections,
  VoiceCatalogSelections,
} from "../features/read-aloud/voiceCatalogSelection";
import {
  isPrimaryButton,
  type PrimaryButton,
} from "@t3tools/client-runtime/voice-controls/primaryButton";
import { ThreadProject } from "./thread-project";

const isThreadListActiveCollapsedScopes = Schema.is(Schema.Array(Schema.NullOr(EnvironmentId)));

const ThreadListEnvironmentGrouping = Schema.Struct({
  order: Schema.optional(Schema.Array(EnvironmentId)),
  collapsed: Schema.optional(Schema.Array(EnvironmentId)),
  workingExpanded: Schema.optional(Schema.Array(EnvironmentId)),
  snoozedExpanded: Schema.optional(Schema.Array(EnvironmentId)),
  settledExpanded: Schema.optional(Schema.Array(EnvironmentId)),
});
export type ThreadListEnvironmentGrouping = typeof ThreadListEnvironmentGrouping.Type;
const isThreadListEnvironmentGrouping = Schema.is(ThreadListEnvironmentGrouping);

const AssistantModels = Schema.Record(Schema.String, ModelSelection);
const isAssistantModels = Schema.is(AssistantModels);
const isThreadProject = Schema.is(ThreadProject);
// fork(voice-controls) remember-read-mode-thread
const ReadModeThread = Schema.Struct({ environmentId: EnvironmentId, threadId: ThreadId });
const isReadModeThread = Schema.is(ReadModeThread);
const isPlaybackOptions = Schema.is(PlaybackOptions);
const isProjectVoiceSelections = Schema.is(ProjectVoiceSelections);
const isVoiceCatalogSelections = Schema.is(VoiceCatalogSelections);

export interface ForkMobilePreferences {
  // fork(voice-controls) store-read-aloud-music-mode
  readonly readAloudMusicMode?: "duck" | "pause";
  readonly readAloudPlayback?: PlaybackOptions;
  readonly voiceCatalogSelections?: VoiceCatalogSelections;
  readonly primaryVoiceButton?: PrimaryButton | null;
  readonly readToolDescriptions?: boolean;
  readonly projectVoiceSelections?: ProjectVoiceSelections;
  readonly readModeThread?: typeof ReadModeThread.Type | null;
  // fork(android-assistant) default-assistant-project
  readonly assistantExternal?: boolean;
  readonly assistantLocked?: boolean;
  readonly assistantAppAccess?: boolean;
  readonly assistantQuiet?: number;
  readonly assistantButtonSilence?: boolean;
  readonly assistantRepeat?: "recent" | "new" | "caller";
  readonly assistantDefault?: "record" | "live";
  readonly assistantModels?: typeof AssistantModels.Type;
  readonly assistantProject?: typeof ThreadProject.Type | null;
  readonly keepScreenOn?: boolean;
  readonly threadListActiveCollapsedScopes?: ReadonlyArray<EnvironmentId | null>;
  readonly sidebarEnvironmentGroupingEnabled?: boolean;
  readonly threadListEnvironmentGrouping?: ThreadListEnvironmentGrouping;
}

export function sanitizeForkMobilePreferences(parsed: ForkMobilePreferences) {
  const preferences: { -readonly [K in keyof ForkMobilePreferences]: ForkMobilePreferences[K] } =
    {};
  if (parsed.readAloudMusicMode === "pause" || parsed.readAloudMusicMode === "duck")
    preferences.readAloudMusicMode = parsed.readAloudMusicMode;
  if (isPlaybackOptions(parsed.readAloudPlayback))
    preferences.readAloudPlayback = parsed.readAloudPlayback;
  if (isVoiceCatalogSelections(parsed.voiceCatalogSelections))
    preferences.voiceCatalogSelections = parsed.voiceCatalogSelections;
  if (parsed.primaryVoiceButton === null || isPrimaryButton(parsed.primaryVoiceButton))
    preferences.primaryVoiceButton = parsed.primaryVoiceButton;
  if (typeof parsed.readToolDescriptions === "boolean")
    preferences.readToolDescriptions = parsed.readToolDescriptions;
  if (isProjectVoiceSelections(parsed.projectVoiceSelections))
    preferences.projectVoiceSelections = parsed.projectVoiceSelections;
  if (isReadModeThread(parsed.readModeThread)) preferences.readModeThread = parsed.readModeThread;
  if (typeof parsed.assistantAppAccess === "boolean")
    preferences.assistantAppAccess = parsed.assistantAppAccess;
  if (typeof parsed.assistantLocked === "boolean")
    preferences.assistantLocked = parsed.assistantLocked;
  if (typeof parsed.assistantButtonSilence === "boolean")
    preferences.assistantButtonSilence = parsed.assistantButtonSilence;
  if (
    typeof parsed.assistantQuiet === "number" &&
    [0, 1500, 2000, 3000].includes(parsed.assistantQuiet)
  )
    preferences.assistantQuiet = parsed.assistantQuiet;
  if (
    parsed.assistantRepeat === "recent" ||
    parsed.assistantRepeat === "new" ||
    parsed.assistantRepeat === "caller"
  )
    preferences.assistantRepeat = parsed.assistantRepeat;
  if (typeof parsed.assistantExternal === "boolean")
    preferences.assistantExternal = parsed.assistantExternal;
  if (parsed.assistantDefault === "live" || parsed.assistantDefault === "record")
    preferences.assistantDefault = parsed.assistantDefault;
  if (isAssistantModels(parsed.assistantModels))
    preferences.assistantModels = parsed.assistantModels;
  if (parsed.assistantProject === null || isThreadProject(parsed.assistantProject)) {
    preferences.assistantProject = parsed.assistantProject;
  }
  if (typeof parsed.keepScreenOn === "boolean") preferences.keepScreenOn = parsed.keepScreenOn;
  if (isThreadListActiveCollapsedScopes(parsed.threadListActiveCollapsedScopes)) {
    preferences.threadListActiveCollapsedScopes = parsed.threadListActiveCollapsedScopes;
  }
  if (typeof parsed.sidebarEnvironmentGroupingEnabled === "boolean") {
    preferences.sidebarEnvironmentGroupingEnabled = parsed.sidebarEnvironmentGroupingEnabled;
  }
  if (isThreadListEnvironmentGrouping(parsed.threadListEnvironmentGrouping)) {
    preferences.threadListEnvironmentGrouping = parsed.threadListEnvironmentGrouping;
  }
  return preferences;
}
