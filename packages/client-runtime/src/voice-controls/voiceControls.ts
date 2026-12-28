import { resolveComposerDispatchMode } from "../state/composerDispatch.ts";

import type { ActiveTurnComposerAction } from "../state/composerDispatch.ts";

export interface VoiceDispatchContext {
  readonly activeThreadBusy: boolean;
  readonly setupRunning: boolean;
  readonly canSteerActiveTurn: boolean;
  readonly followUpBehavior: Extract<ActiveTurnComposerAction, "queue" | "steer">;
}

export function resolveVoiceDispatchMode(current: VoiceDispatchContext) {
  if (!current.activeThreadBusy) return "start";
  if (current.setupRunning) return "queue";
  const mode = resolveComposerDispatchMode({
    running: true,
    canSteer: current.canSteerActiveTurn,
    alternateModifier: false,
    activeTurnDefault: current.followUpBehavior,
  });
  return mode === "steer" || mode === "queue" ? mode : "start";
}

export type VoiceMode = "write" | "read" | "live";

export type OverlayFailure =
  | "overlay-permission"
  | "microphone-permission"
  | "notifications-permission"
  | "unavailable";

interface ModeContext {
  readonly mode: VoiceMode;
  readonly liveBusy: boolean;
  readonly recordingBusy: boolean;
  readonly canRead: boolean;
  readonly canLive: boolean;
}

export function canSelectMode(context: ModeContext, mode: VoiceMode): boolean {
  if (mode === context.mode) return true;
  if (context.liveBusy || context.recordingBusy) return false;
  return mode === "write" || (mode === "read" ? context.canRead : context.canLive);
}

export interface VoiceTarget {
  readonly environmentId: string;
  readonly threadId: string;
}

export function canSubmitTranscript(input: {
  readonly started: VoiceTarget;
  readonly current: VoiceTarget;
  readonly connected: boolean;
  readonly focused: boolean;
  readonly authorized: boolean;
  readonly blocked: boolean;
  readonly cancelled: boolean;
}): boolean {
  return (
    input.started.environmentId === input.current.environmentId &&
    input.started.threadId === input.current.threadId &&
    input.connected &&
    input.focused &&
    input.authorized &&
    !input.blocked &&
    !input.cancelled
  );
}

export type VoiceControlAction =
  | "liveStart"
  | "liveEnd"
  | "mute"
  | "record"
  | "cancelRecording"
  | "saveRecording"
  | "previous"
  | "pause"
  | "next"
  | "stopPlayback";

export type VoiceControlIntent =
  | VoiceControlAction
  | "cancelLive"
  | "unmute"
  | "sendRecording"
  | "sendingRecording"
  | "openingMicrophone"
  | "resumeReading";

export interface VoiceControlState extends ModeContext {
  readonly permitted: boolean;
  readonly blocked: boolean;
  readonly liveBlocked: boolean;
  readonly audioInputBusy: boolean;
  readonly canStartLive: boolean;
  readonly liveConnected: boolean;
  readonly liveStopping: boolean;
  readonly muted: boolean;
  readonly recording: boolean;
  readonly recordingPreparing: boolean;
  readonly recordingSending: boolean;
  readonly canRecord: boolean;
  readonly readEnabled: boolean;
  readonly messageReading?: boolean;
  readonly playback?:
    | {
        readonly previous: boolean;
        readonly next: boolean;
        readonly requested: boolean;
      }
    | undefined;
  readonly floating: boolean;
  readonly overlayOpening: boolean;
}

export interface VoiceButton {
  readonly action: VoiceControlAction;
  readonly intent: VoiceControlIntent;
  readonly enabled: boolean;
  readonly size: 56 | 88 | 110;
  readonly kind?: "primary" | "danger";
}

export function voiceButtons(state: VoiceControlState): readonly VoiceButton[] {
  if (state.mode === "write" && !state.floating) return [];
  if (state.mode === "live") {
    if (!state.liveBusy) {
      return [
        {
          action: "liveStart",
          intent: "liveStart",
          enabled:
            state.permitted && state.canStartLive && !state.liveBlocked && !state.audioInputBusy,
          size: 88,
          kind: "primary",
        },
      ];
    }
    return [
      {
        action: "mute",
        intent: state.muted ? "unmute" : "mute",
        enabled: state.liveConnected,
        size: 88,
      },
      {
        action: "liveEnd",
        intent: state.liveConnected ? "liveEnd" : "cancelLive",
        enabled: !state.liveStopping,
        size: 88,
        kind: "danger",
      },
    ];
  }
  const playback =
    state.recordingBusy || state.recording || state.recordingPreparing || state.recordingSending
      ? undefined
      : state.playback;
  return [
    { action: "stopPlayback", intent: "stopPlayback", enabled: Boolean(playback), size: 56 },
    { action: "previous", intent: "previous", enabled: playback?.previous === true, size: 56 },
    {
      action: "pause",
      intent: playback?.requested ? "pause" : "resumeReading",
      enabled: Boolean(playback),
      size: 56,
    },
    { action: "next", intent: "next", enabled: playback?.next === true, size: 56 },
    {
      action: "record",
      intent: state.recording
        ? "sendRecording"
        : state.recordingSending
          ? "sendingRecording"
          : state.recordingPreparing
            ? "openingMicrophone"
            : "record",
      enabled:
        state.recording ||
        (state.permitted &&
          state.canRecord &&
          !state.blocked &&
          !state.recordingBusy &&
          !state.audioInputBusy),
      size: 110,
      kind: "danger",
    },
    ...(state.recordingBusy
      ? [{ action: "cancelRecording", intent: "cancelRecording", enabled: true, size: 56 } as const]
      : []),
  ];
}

export type VoiceEvent =
  | { readonly type: "select"; readonly mode: VoiceMode }
  | { readonly type: "control"; readonly action: VoiceControlAction }
  | { readonly type: "end" | "leave" | "background" | "offline" | "resume" | "overlayReady" };

export type VoiceEffect =
  | "dismissKeyboard"
  | "stopManualPlayback"
  | "enableReading"
  | "resumeReading"
  | "disableReading"
  | "write"
  | "read"
  | "live"
  | "startLive"
  | "stopLive"
  | "toggleMute"
  | "startRecording"
  | "finishRecording"
  | "saveRecording"
  | "cancelAndResumeRecording"
  | "previous"
  | "next"
  | "pause"
  | "play"
  | "stopCurrent"
  | "stopOverlay";

const stopAudio = ["saveRecording", "disableReading", "stopLive"] as const;
const endVoice = [...stopAudio, "stopOverlay", "write"] as const;

export function decideVoiceEvent(
  state: VoiceControlState,
  event: VoiceEvent,
): readonly VoiceEffect[] {
  const stopMessage =
    state.mode === "read" && state.messageReading ? (["stopCurrent"] as const) : [];
  switch (event.type) {
    case "end":
      return [...stopMessage, ...endVoice];
    case "leave":
      return state.mode === "live" ? endVoice : [...stopMessage, ...stopAudio, "stopOverlay"];
    case "background":
      // Read mode outlives a locked screen: its player and recorder decide for themselves.
      return state.mode === "read" || state.floating || state.overlayOpening ? [] : endVoice;
    case "offline":
      return state.mode === "live" ? endVoice : [];
    case "resume":
      if (state.mode !== "read" || !state.canRead || state.recordingBusy) return [];
      return [state.readEnabled ? "resumeReading" : "enableReading"];
    case "overlayReady":
      return state.mode === "read" && !state.readEnabled ? ["enableReading"] : [];
    case "select": {
      if (!canSelectMode(state, event.mode)) return [];
      if (event.mode === state.mode) {
        return event.mode === "read" && state.canRead && !state.readEnabled
          ? ["enableReading"]
          : [];
      }
      switch (event.mode) {
        case "write":
          return [...stopMessage, ...stopAudio, "write"];
        case "read":
          return [
            "dismissKeyboard",
            ...(state.messageReading ? [] : (["stopManualPlayback"] as const)),
            ...(state.readEnabled ? [] : (["enableReading"] as const)),
            "read",
          ];
        case "live":
          return ["dismissKeyboard", ...stopMessage, "disableReading", "live"];
      }
    }
    case "control": {
      if (event.action === "saveRecording") {
        return state.recording || state.recordingPreparing || state.recordingSending
          ? ["saveRecording"]
          : [];
      }
      if (!voiceButtons(state).some((button) => button.action === event.action && button.enabled)) {
        return [];
      }
      switch (event.action) {
        case "liveStart":
          return ["stopManualPlayback", "startLive"];
        case "liveEnd":
          return state.floating || state.overlayOpening ? endVoice : ["stopLive"];
        case "mute":
          return ["toggleMute"];
        case "record":
          return [state.recording ? "finishRecording" : "startRecording"];
        case "cancelRecording":
          return ["cancelAndResumeRecording"];
        case "previous":
        case "next":
          return [event.action];
        case "pause":
          return [state.playback?.requested ? "pause" : "play"];
        case "stopPlayback":
          return ["stopCurrent"];
      }
    }
  }
}

export type DeliveryHold = "blocked" | "offline" | "access";

/** Why a recording has to wait instead of being sent now. */
export function deliveryHold(input: Parameters<typeof canSubmitTranscript>[0]) {
  if (input.cancelled || canSubmitTranscript(input)) return null;
  if (!input.connected) return "offline" satisfies DeliveryHold;
  return input.blocked ? "blocked" : "access";
}

export function canOpenVoiceOverlay(state: VoiceControlState) {
  return state.permitted && !state.floating && !state.overlayOpening;
}

export function formatLiveDuration(startedAtMs: number, nowMs: number): string {
  const seconds = Math.floor(Math.max(0, nowMs - startedAtMs) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function overlayNeedsMicrophone(mode: VoiceMode, recording: boolean): boolean {
  return mode === "live" || recording;
}

export function resolveVoiceStarts(state: VoiceControlState) {
  return {
    canRecordNow:
      state.permitted &&
      state.canRecord &&
      !state.blocked &&
      !state.recordingBusy &&
      !state.audioInputBusy,
    canStartLiveNow:
      state.mode === "live" &&
      voiceButtons(state).some((control) => control.action === "liveStart" && control.enabled),
  };
}
