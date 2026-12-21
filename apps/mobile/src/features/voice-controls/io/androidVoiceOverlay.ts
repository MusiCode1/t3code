import { requireOptionalNativeModule } from "expo";
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from "expo-audio";
import { AppState, PermissionsAndroid, Platform } from "react-native";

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

type OverlayAction = VoiceControlAction | "open" | "end" | "lost";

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

interface AssistantPanelModel {
  readonly targets: ReadonlyArray<AssistantPanelTarget>;
  readonly appearance: "light" | "dark";
  readonly direction: "ltr" | "rtl";
  readonly title: string;
  readonly blocked: string;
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

interface AndroidVoiceOverlay {
  isAvailable(): boolean;
  assistantRole?(): Promise<"active" | "inactive" | "unavailable">;
  chooseAssistant?(): Promise<boolean>;
  takeAssistantLaunch?(): Promise<boolean>;
  showAssistantPanel?(model: AssistantPanelModel): Promise<boolean>;
  takeAssistantSelection?(): Promise<AssistantPanelChoice | null>;
  returnToPreviousApp?(): Promise<boolean>;
  bringConversationToFront?(): Promise<boolean>;
  getAssistantPin?(): Promise<string | null>;
  setAssistantPin?(pin: string | null): Promise<void>;
  setOverlayVisible?(visible: boolean, expanded?: boolean): Promise<void>;
  elapsedRealtime?(): number;
  canDrawOverlays(): Promise<boolean>;
  requestOverlayPermission(): Promise<void>;
  start(snapshot: OverlaySnapshot): Promise<boolean>;
  update(snapshot: OverlaySnapshot): Promise<void>;
  stop(): Promise<void>;
  addListener(
    event: "onAction",
    listener: (event: { action: OverlayAction; sessionId?: string }) => void,
  ): { remove(): void };
}

type NativeVoiceOverlay = AndroidVoiceOverlay & {
  addListener(event: "onAssistantLaunch", listener: () => void): { remove(): void };
};

const nativeOverlay =
  Platform.OS === "android" && Number(Platform.Version) >= 26
    ? requireOptionalNativeModule<NativeVoiceOverlay>("T3VoiceOverlay")
    : null;

export const androidVoiceOverlay = nativeOverlay?.isAvailable() ? nativeOverlay : null;

export function addAssistantLaunchListener(listener: () => void) {
  return androidVoiceOverlay?.addListener("onAssistantLaunch", listener);
}

export function liveClockNow(): number {
  return androidVoiceOverlay?.elapsedRealtime?.() ?? performance.now();
}

export async function prepareAndroidVoiceOverlay(needsMicrophone = true) {
  const overlay = androidVoiceOverlay;
  if (!overlay || AppState.currentState !== "active") return "unavailable";
  if (!(await overlay.canDrawOverlays())) {
    await overlay.requestOverlayPermission();
    return "settings";
  }
  if (needsMicrophone) {
    const microphone = await getRecordingPermissionsAsync();
    if (!microphone.granted && !(await requestRecordingPermissionsAsync()).granted) {
      return "unavailable";
    }
  }
  if (Number(Platform.Version) >= 33) {
    const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
    if (!(await PermissionsAndroid.check(permission))) {
      const result = await PermissionsAndroid.request(permission);
      if (result !== PermissionsAndroid.RESULTS.GRANTED) return "unavailable";
    }
  }
  return "ready";
}
