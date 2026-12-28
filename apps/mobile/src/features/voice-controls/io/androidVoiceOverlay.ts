import type { PhoneAction, PhoneResult } from "@t3tools/contracts/phoneControl";
import type { UploadChatImageAttachment } from "@t3tools/contracts/chatAttachment";
import { requireOptionalNativeModule } from "expo";
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from "expo-audio";
import { AppState, PermissionsAndroid, Platform } from "react-native";

import type { AssistantAudio } from "./savedRecordings";
import type { OverlayFailure } from "@t3tools/client-runtime/voice-controls/voiceControls";
import type {
  VoiceDisplayIcon,
  VoiceDisplayKind,
  VoiceTone,
  VoiceTransportAction,
  VoiceTransportIcon,
  VoiceTransportSlotId,
} from "@t3tools/client-runtime/voice-controls/voiceState";

export interface OverlaySlot {
  readonly slot: VoiceTransportSlotId;
  readonly action: VoiceTransportAction | "expandWrite";
  readonly icon: VoiceTransportIcon | "keyboard";
  readonly label: string;
  readonly enabled: boolean;
  readonly solid?: boolean;
  readonly halo?: boolean;
  readonly callGo?: boolean;
}

export type OverlayPhoneShareState =
  | "off"
  | "reconnecting"
  | "needsAccessibility"
  | "pickingApp"
  | "active";

export interface PhoneShareNativeState {
  readonly accessibilityEnabled: boolean;
  readonly assistantLease?: string | null;
  readonly sharing: boolean;
  readonly lease: string | null;
  readonly singleApp: boolean;
  readonly appPackage: string | null;
  readonly appLabel: string | null;
}

export interface OverlaySnapshot {
  readonly title: string;
  readonly projectTitle?: string;
  readonly sessionId?: string;
  readonly environmentId?: string;
  readonly threadId?: string;
  readonly serverTitle?: string;
  readonly direction?: "ltr" | "rtl";
  readonly microphoneService?: boolean;
  readonly appearance?: "light" | "dark" | "system";
  readonly mode?: "write" | "read" | "live";
  readonly inputMode?: "write" | "voice";
  readonly autoRead?: boolean;
  readonly canRead?: boolean;
  readonly canToggleAutoRead?: boolean;
  readonly autoReadLabel?: string;
  readonly canSendText?: boolean;
  readonly writeModeLabel?: string;
  readonly voiceModeLabel?: string;
  readonly writePlaceholder?: string;
  readonly writeSendLabel?: string;
  readonly replyPreview?: string;
  readonly phoneControlAvailable?: boolean;
  readonly phoneShareState?: OverlayPhoneShareState;
  readonly phoneShareActive?: boolean;
  readonly phoneShareLabel?: string;
  readonly phoneShareCompactLabel?: string;
  readonly phoneShareStopLabel?: string;
  readonly phoneSharePickLabel?: string;
  readonly phoneShareSettingsLabel?: string;
  readonly phoneShareNotice?: string;
  readonly kind: VoiceDisplayKind;
  readonly tone: VoiceTone;
  readonly icon: VoiceDisplayIcon | "keyboard";
  readonly workingDots: boolean;
  readonly status: string;
  readonly caption?: string;
  readonly badgeLabel?: string;
  readonly clockStartedAtMs?: number;
  readonly durationLabel?: string;
  readonly speedLabel?: string;
  readonly speedAccessibilityLabel?: string;
  readonly newThreadLabel?: string;
  readonly trackAction?: string;
  readonly trackActionLabel?: string;
  readonly trackActionIcon?: string;
  readonly segmentIndex?: number;
  readonly segmentCount?: number;
  readonly savedPlaying?: boolean;
  readonly savedPlaybackProgress?: number;
  readonly deletePromptLabel?: string;
  readonly deleteConfirmLabel?: string;
  readonly deleteCancelLabel?: string;
  readonly disabledReasonLabel?: string;
  readonly callLayout: boolean;
  readonly slots: ReadonlyArray<OverlaySlot>;
  readonly compactSecondary?: OverlaySlot;
  readonly compactRed: OverlaySlot;
  readonly panelTitle: string;
  readonly collapseLabel: string;
  readonly openLabel: string;
  readonly endLabel: string;
}

type OverlayAction =
  | VoiceTransportAction
  | "sendSaved"
  | "deleteSavedConfirmed"
  | "cycleSpeed"
  | "newThread"
  | "retryRead"
  | "inputWrite"
  | "inputVoice"
  | "toggleAutoRead"
  | "assistantActivated"
  | "phoneShareStart"
  | "phoneShareStartSingle"
  | "phoneSharePickApp"
  | "phoneShareSettings"
  | "phoneShareStop"
  | "end"
  | "lost";

interface AssistantPanelTarget {
  readonly environmentId: string;
  readonly threadId: string;
  readonly environmentLabel: string;
  readonly title: string;
  readonly blocked: boolean;
  readonly live: boolean;
  readonly read: boolean;
  readonly initial: boolean;
}

export interface AssistantPanelModel {
  readonly targets: ReadonlyArray<AssistantPanelTarget>;
  readonly appearance: "light" | "dark";
  readonly direction: "ltr" | "rtl";
  readonly title: string;
  readonly blocked: string;
  readonly empty: string;
  readonly live: string;
  readonly read: string;
  readonly pin: string;
  readonly unpin: string;
  readonly choose: string;
  readonly close: string;
}

export type AssistantPanelChoice = Pick<AssistantPanelTarget, "environmentId" | "threadId"> & {
  readonly mode: "open" | "live" | "read";
};

export interface OverlayReturnRequest {
  readonly id: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly remainingMs: number;
}

export interface RecordingServiceLabels {
  readonly title: string;
  readonly text: string;
  readonly stop: string;
}

export interface PhoneSettings {
  readonly enabled: boolean;
  readonly active: boolean;
  readonly groups: boolean;
  readonly allowed: string[];
  readonly apps: string[];
  readonly labels?: Record<string, string>;
  readonly rules: { id: string; match: string; text: string }[];
}

export interface InstantRequest {
  readonly wakeWord?: string;
  readonly captured: boolean;
  readonly recordingId?: string;
  readonly id: number;
  readonly session: string;
  readonly mode: "record" | "live" | "sentence" | "read";
  readonly locked: boolean;
  readonly project: string;
  readonly fresh: boolean;
}
interface AndroidVoiceOverlay {
  configureAssistant(configuration: string): void;
  instantRequest(): Promise<InstantRequest | null>;
  instantCurrent(id: number): boolean;
  recoverAssistantAudio(project: string | null): Promise<AssistantAudio[]>;
  finishAssistantAudio(id: string, token: string, adopted: boolean): boolean;
  instantFiles(): Promise<AssistantAudio[]>;
  instantAudio(id: number): Promise<AssistantAudio | null>;
  instantDone(id: number, failed: boolean): Promise<void>;
  stopInstantAudio(id: string, discard: boolean): Promise<void>;
  buttonAudio(
    id: string,
    quiet: number,
    environmentId: string,
    threadId: string,
    wakeWord: string | null,
  ): Promise<AssistantAudio | null>;
  phoneSettings?(command: string, value: string): Promise<PhoneSettings | null>;
  setAnnouncementDucking?(lease: string, duck: boolean): Promise<void>;
  shareAssistant?(
    lease: string,
    title: string,
    stop: string,
    phrase: string,
    namedPhrase: string,
    duck: boolean,
  ): Promise<boolean>;
  isAvailable(): boolean;
  assistantRole?(): Promise<"active" | "inactive" | "unavailable">;
  chooseAssistant?(): Promise<boolean>;
  previewAssistantScreen?(environment: string, thread: string, title: string): Promise<void>;
  bindAssistantScreen?(environment: string, thread: string, id: string): Promise<void>;
  consumeAssistantScreen?(
    environment: string,
    thread: string,
    id: string,
  ): Promise<UploadChatImageAttachment | null>;
  startPhoneShare?(
    lease: string,
    singleApp: boolean,
  ): Promise<"started" | "needs_accessibility" | "unavailable">;
  invalidateReplies?(lease: string): Promise<void>;
  stopPhoneShare?(lease?: string | null): Promise<void>;
  pickPhoneShareApp?(lease: string): Promise<boolean>;
  openAccessibilitySettings?(): Promise<boolean>;
  phoneShareState?(): Promise<PhoneShareNativeState>;
  phoneShared?(lease: string): Promise<boolean>;
  phoneAction?(lease: string, action: PhoneAction): Promise<string | PhoneResult>;
  assistantBusy?(busy: boolean): void;
  finishExternal?(deadline: number): Promise<void>;
  takeAssistantLaunch?(): Promise<{
    command: boolean;
    mode: string;
    newThread: boolean;
    deadline: number;
  } | null>;
  showAssistantPanel?(model: AssistantPanelModel): Promise<boolean>;
  awaitAssistantPanelDismissal?(panelId: string): Promise<void>;
  updateAssistantPanel?(model: AssistantPanelModel): Promise<void>;
  takeAssistantSelection?(): Promise<AssistantPanelChoice | null>;
  returnToPreviousApp?(): Promise<boolean>;
  peekOverlayReturnRequest?(): Promise<OverlayReturnRequest | null>;
  acknowledgeOverlayReturnRequest?(id: string): Promise<void>;
  getAssistantPin?(): Promise<string | null>;
  setAssistantPin?(pin: string | null): Promise<void>;
  setOverlayVisible?(visible: boolean, expanded?: boolean): Promise<void>;
  elapsedRealtime?(): number;
  startRecordingService?(labels: RecordingServiceLabels): Promise<boolean>;
  stopRecordingService?(): Promise<void>;
  canDrawOverlays(): Promise<boolean>;
  requestOverlayPermission(): Promise<boolean>;
  start(snapshot: OverlaySnapshot): Promise<boolean>;
  update(snapshot: OverlaySnapshot): Promise<void>;
  readonly supportsRecordingTicks?: boolean;
  updateAudioLevels?(levels: ReadonlyArray<number>): Promise<void>;
  stop(sessionId: string, cancelReturn: boolean): Promise<void>;
  addListener(
    event: "onAction",
    listener: (event: { action: OverlayAction; sessionId?: string }) => void,
  ): { remove(): void };
}

type NativeVoiceOverlay = AndroidVoiceOverlay & {
  addListener(
    event: "onSubmitText",
    listener: (event: { text: string; sessionId?: string }) => void,
  ): { remove(): void };
  addListener(
    event: "onPhoneShareChanged",
    listener: (event: PhoneShareNativeState) => void,
  ): { remove(): void };
  addListener(
    event: "onRecordingTick",
    listener: (event: { sessionId?: string | null }) => void,
  ): { remove(): void };
  addListener(
    event: "onRecordingEnded",
    listener: (event: { reason: "stop" | "lost" }) => void,
  ): { remove(): void };
  addListener(
    event: "onInstantAssistant",
    listener: (event: { cancelled?: number }) => void,
  ): { remove(): void };
  addListener(
    event: "onAssistantLaunch" | "onAssistantPanelDismissed" | "onOverlayReturnRequested",
    listener: () => void,
  ): { remove(): void };
};

const nativeOverlay =
  Platform.OS === "android" && Number(Platform.Version) >= 26
    ? requireOptionalNativeModule<NativeVoiceOverlay>("T3VoiceOverlay")
    : null;

export const androidVoiceOverlay = nativeOverlay?.isAvailable() ? nativeOverlay : null;

export function addSubmitTextListener(
  listener: (event: { text: string; sessionId?: string }) => void,
) {
  return androidVoiceOverlay?.addListener("onSubmitText", listener);
}

export function addPhoneShareChangedListener(listener: (event: PhoneShareNativeState) => void) {
  return androidVoiceOverlay?.addListener("onPhoneShareChanged", listener);
}

export function addAssistantLaunchListener(listener: () => void) {
  return androidVoiceOverlay?.addListener("onAssistantLaunch", listener);
}

export function addAssistantPanelDismissedListener(listener: () => void) {
  return androidVoiceOverlay?.addListener("onAssistantPanelDismissed", listener);
}

export function addRecordingTickListener(listener: (sessionId?: string) => void) {
  if (!androidVoiceOverlay?.supportsRecordingTicks) return null;
  return androidVoiceOverlay.addListener("onRecordingTick", ({ sessionId }) =>
    listener(sessionId ?? undefined),
  );
}

export function addRecordingEndedListener(listener: () => void) {
  return androidVoiceOverlay?.addListener("onRecordingEnded", listener);
}

export function liveClockNow(): number {
  return androidVoiceOverlay?.elapsedRealtime?.() ?? performance.now();
}

function requestOverlayPermission(overlay: AndroidVoiceOverlay, signal: AbortSignal) {
  return new Promise<boolean>((resolve, reject) => {
    let background = false;
    const cleanup = () => {
      subscription.remove();
      signal.removeEventListener("abort", cancel);
    };
    const cancel = () => {
      cleanup();
      resolve(false);
    };
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") background = true;
      if (state === "active" && background) {
        cleanup();
        void overlay.canDrawOverlays().then(resolve, reject);
      }
    });
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) {
      cancel();
      return;
    }
    void overlay.requestOverlayPermission().then(
      (launched) => {
        if (!launched) cancel();
      },
      (error) => {
        cleanup();
        reject(error);
      },
    );
  });
}

export function microphoneGranted(): Promise<boolean> {
  return getRecordingPermissionsAsync().then(
    ({ granted }) => granted,
    () => false,
  );
}

export async function prepareAndroidVoiceOverlay(
  needsMicrophone: boolean,
  signal: AbortSignal,
): Promise<"ready" | OverlayFailure> {
  const overlay = androidVoiceOverlay;
  if (!overlay || AppState.currentState !== "active" || signal.aborted) return "unavailable";
  if (!(await overlay.canDrawOverlays()) && !(await requestOverlayPermission(overlay, signal))) {
    return "overlay-permission";
  }
  if (signal.aborted) return "unavailable";
  if (needsMicrophone) {
    const microphone = await getRecordingPermissionsAsync();
    if (signal.aborted) return "unavailable";
    if (!microphone.granted && !(await requestRecordingPermissionsAsync()).granted) {
      return "microphone-permission";
    }
  }
  if (signal.aborted) return "unavailable";
  if (Number(Platform.Version) >= 33) {
    const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
    if (!(await PermissionsAndroid.check(permission))) {
      if (signal.aborted) return "unavailable";
      const result = await PermissionsAndroid.request(permission);
      if (result !== PermissionsAndroid.RESULTS.GRANTED) return "notifications-permission";
    }
  }
  return "ready";
}
