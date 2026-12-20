import { requireOptionalNativeModule } from "expo";
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from "expo-audio";
import { AppState, PermissionsAndroid, Platform } from "react-native";

import type { VoiceControlAction } from "../core/voiceControls";

export interface VoiceControl {
  readonly action: VoiceControlAction;
  readonly label: string;
  readonly enabled: boolean;
  readonly glyph?: string;
  readonly kind?: "primary" | "danger";
  readonly size?: number;
}

export interface OverlaySnapshot {
  readonly title: string;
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

interface AndroidVoiceOverlay {
  isAvailable(): boolean;
  elapsedRealtime?(): number;
  canDrawOverlays(): Promise<boolean>;
  requestOverlayPermission(): Promise<void>;
  start(snapshot: OverlaySnapshot): Promise<boolean>;
  update(snapshot: OverlaySnapshot): Promise<void>;
  stop(): Promise<void>;
  addListener(
    event: "onAction",
    listener: (event: { action: OverlayAction }) => void,
  ): { remove(): void };
}

const nativeOverlay =
  Platform.OS === "android" && Number(Platform.Version) >= 26
    ? requireOptionalNativeModule<AndroidVoiceOverlay>("T3VoiceOverlay")
    : null;

export const androidVoiceOverlay = nativeOverlay?.isAvailable() ? nativeOverlay : null;

export function liveClockNow(): number {
  return androidVoiceOverlay?.elapsedRealtime?.() ?? performance.now();
}

export async function prepareAndroidVoiceOverlay() {
  const overlay = androidVoiceOverlay;
  if (!overlay || AppState.currentState !== "active") return "unavailable";
  if (!(await overlay.canDrawOverlays())) {
    await overlay.requestOverlayPermission();
    return "settings";
  }
  const microphone = await getRecordingPermissionsAsync();
  if (!microphone.granted && !(await requestRecordingPermissionsAsync()).granted) {
    return "unavailable";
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
