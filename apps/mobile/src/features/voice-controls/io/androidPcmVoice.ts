import { getEnvironmentVoiceAudioUrl } from "@t3tools/client-runtime/voice-controls/realtimeVoice";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { VoiceCallInput } from "@t3tools/contracts/voice";
import * as Option from "effect/Option";
import { requireOptionalNativeModule } from "expo";
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from "expo-audio";
import { Platform } from "react-native";

import { appAtomRegistry } from "../../../state/atom-registry";
import { environmentSession } from "../../../state/session";
import { runSpeech } from "../../voice-input/voiceDestination";

export interface NativePcmVoiceStateEvent {
  readonly callId: string;
  readonly state: "connected" | "closed" | "error";
  readonly detail?: string;
}

interface NativePcmVoiceModule {
  isAvailable(): boolean;
  start(callId: string, url: string): Promise<boolean>;
  setMuted(callId: string, muted: boolean): Promise<void>;
  stop(callId?: string | null): Promise<void>;
  addListener?(
    event: "onState",
    listener: (event: NativePcmVoiceStateEvent) => void,
  ): { remove(): void };
}

const native =
  Platform.OS === "android"
    ? requireOptionalNativeModule<NativePcmVoiceModule>("T3PcmVoice")
    : null;

export const hasAndroidPcmVoice =
  Platform.OS === "android" && native !== null && native.isAvailable();

export async function ensureMicrophonePermission(): Promise<boolean> {
  const existing = await getRecordingPermissionsAsync().catch(() => ({ granted: false }));
  if (existing.granted) return true;
  const requested = await requestRecordingPermissionsAsync().catch(() => ({ granted: false }));
  return requested.granted;
}

export async function resolveVoiceAudioUrl(
  environmentId: EnvironmentId,
  input: VoiceCallInput,
  signal: AbortSignal,
): Promise<string | null> {
  const prepared = Option.getOrNull(
    appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(environmentId)),
  );
  if (prepared === null) return null;
  return await runSpeech(getEnvironmentVoiceAudioUrl(prepared, input), signal);
}

export const androidPcmVoice = {
  available: hasAndroidPcmVoice,
  start: (callId: string, url: string) => native?.start(callId, url) ?? Promise.resolve(false),
  setMuted: (callId: string, muted: boolean) =>
    native?.setMuted(callId, muted) ?? Promise.resolve(),
  stop: (callId?: string) => native?.stop(callId ?? null) ?? Promise.resolve(),
  addStateListener: (listener: (event: NativePcmVoiceStateEvent) => void) =>
    native?.addListener?.("onState", listener),
};
