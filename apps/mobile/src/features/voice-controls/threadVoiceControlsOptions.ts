import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { VoiceTransport } from "@t3tools/contracts/voice";
import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import type {
  VoiceDispatchContext,
  VoiceMode,
} from "@t3tools/client-runtime/voice-controls/voiceControls";

export interface ThreadVoiceControlsOptions extends VoiceDispatchContext {
  readonly surface?: string;
  /** Android is recording an assistant take that no conversation owns yet. */
  readonly assistantRecording?: boolean;
  readonly phoneControl?: boolean;
  readonly phoneAssistant?: boolean;
  readonly thread: EnvironmentThreadShell;
  readonly threadRef: ScopedThreadRef;
  readonly feed?: ReadonlyArray<ThreadFeedEntry>;
  readonly canOperate: boolean;
  readonly canRead: boolean;
  readonly liveTransport: VoiceTransport | undefined;
  readonly connected: boolean;
  readonly blocked: boolean;
  readonly liveBlocked: boolean;
  readonly pendingRequest: boolean;
  readonly pendingRequestLabel?: string;
  readonly activeWorkStartedAt?: string | null;
  readonly windowsDrivePaths?: boolean;
  readonly onStartNewThread?: () => void;
  readonly onModeChange: (mode: VoiceMode) => void;
  readonly dismissKeyboard: () => void;
}
