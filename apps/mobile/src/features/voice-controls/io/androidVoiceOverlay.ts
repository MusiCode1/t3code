import { requireOptionalNativeModule } from "expo";
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from "expo-audio";
import { AppState, PermissionsAndroid, Platform } from "react-native";

import type { OverlayFailure } from "./voiceOverlayLease";
import type { VoiceControlAction, VoiceControlIntent } from "../core/voiceControls";

export interface VoiceControl {
  readonly action: VoiceControlAction;
  readonly label: string;
  readonly enabled: boolean;
  readonly intent?: VoiceControlIntent;
  readonly glyph?: string;
  readonly kind?: "primary" | "danger";
  readonly size?: number;
}

export interface OverlaySnapshot {
  readonly title: string;
  readonly sessionId?: string;
  readonly environmentId?: string;
  readonly threadId?: string;
  readonly serverTitle?: string;
  readonly direction?: "ltr" | "rtl";
  readonly recordingStartedAtMs?: number;
  readonly microphoneService?: boolean;
  readonly appearance?: "light" | "dark";
  readonly mode?: "read" | "live";
  readonly status: string;
  readonly microphone: "active" | "muted" | "off";
  readonly microphoneLabel: string;
  readonly caption?: string;
  readonly liveStartedAtMs?: number;
  readonly panelTitle: string;
  readonly collapseLabel: string;
  readonly openLabel: string;
  readonly endLabel: string;
  readonly controls: ReadonlyArray<VoiceControl>;
}

type OverlayAction = VoiceControlAction | "end" | "lost";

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

interface AndroidVoiceOverlay {
  isAvailable(): boolean;
  assistantRole?(): Promise<"active" | "inactive" | "unavailable">;
  chooseAssistant?(): Promise<boolean>;
  takeAssistantLaunch?(): Promise<boolean>;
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
  stop(sessionId: string, cancelReturn: boolean): Promise<void>;
  addListener(
    event: "onAction",
    listener: (event: { action: OverlayAction; sessionId?: string }) => void,
  ): { remove(): void };
}

type NativeVoiceOverlay = AndroidVoiceOverlay & {
  addListener(
    event: "onRecordingEnded",
    listener: (event: { reason: "stop" | "lost" }) => void,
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

export function addAssistantLaunchListener(listener: () => void) {
  return androidVoiceOverlay?.addListener("onAssistantLaunch", listener);
}

export function addAssistantPanelDismissedListener(listener: () => void) {
  return androidVoiceOverlay?.addListener("onAssistantPanelDismissed", listener);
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
