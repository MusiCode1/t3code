import type { ThreadListStatus } from "../state/threadList.ts";

import type { VoiceMode } from "./voiceControls.ts";

export type VoiceTone = "idle" | "rec" | "work" | "speak" | "need" | "listen";

export type VoiceDisplayKind =
  | "openingThread"
  | "ready"
  | "openingMic"
  | "recording"
  | "saved"
  | "transcribing"
  | "sending"
  | "thinking"
  | "preparingSpeech"
  | "reading"
  | "paused"
  | "needsYou"
  | "sendFailed"
  | "readFailed"
  | "agentFailed"
  | "offline"
  | "liveReady"
  | "liveConnecting"
  | "liveListening"
  | "liveSpeaking"
  | "liveMuted"
  | "liveFailed";

export type VoiceDisplayIcon =
  | "folder"
  | "mic"
  | "record"
  | "saved"
  | "transcribe"
  | "send"
  | "thinking"
  | "volume"
  | "pause"
  | "hand"
  | "alert"
  | "offline"
  | "phone"
  | "muted";

export type VoiceDisabledReason =
  | "openingThread"
  | "openingMic"
  | "sending"
  | "thinking"
  | "needsYou"
  | "offline"
  | "unavailable"
  | "busy"
  | null;

export type VoiceClockSource = "recording" | "thinking" | "live" | "none";

export interface VoiceDisplayInput {
  readonly mode: VoiceMode;
  readonly openingThread?: boolean;
  readonly connected: boolean;
  readonly pendingRequest: boolean;
  readonly threadStatus: ThreadListStatus;
  readonly recordingPhase:
    | "idle"
    | "preparing"
    | "recording"
    | "transcribing"
    | "post-processing"
    | "error";
  readonly delivery: "opening" | "transcribing" | "sending" | null;
  readonly hasSavedRecording: boolean;
  readonly hasSendFailure: boolean;
  readonly hasReadFailure: boolean;
  readonly readEnabled: boolean;
  readonly readReady: boolean;
  readonly messageReading: boolean;
  readonly playback?:
    | {
        readonly requested: boolean;
        readonly waiting: boolean;
        readonly previous: boolean;
        readonly next: boolean;
        readonly index?: number;
        readonly count?: number;
      }
    | undefined;
  readonly canRecord: boolean;
  readonly dictationAvailable?: boolean;
  readonly livePhase:
    | "idle"
    | "microphone"
    | "signaling"
    | "loading"
    | "connecting"
    | "connected"
    | "stopping"
    | "error";
  readonly liveMuted: boolean;
  readonly liveSpeaking: boolean;
}

export interface VoiceDisplayState {
  readonly kind: VoiceDisplayKind;
  readonly tone: VoiceTone;
  readonly tinted: boolean;
  readonly icon: VoiceDisplayIcon;
  readonly workingDots: boolean;
  readonly clock: VoiceClockSource;
  readonly savedBadge: boolean;
  readonly pendingBadge: boolean;
  readonly canRecord: boolean;
  readonly disabledReason: VoiceDisabledReason;
  readonly live: boolean;
}

const META: Record<
  VoiceDisplayKind,
  {
    readonly tone: VoiceTone;
    readonly icon: VoiceDisplayIcon;
    readonly workingDots?: boolean;
    readonly clock?: VoiceClockSource;
    readonly live?: boolean;
  }
> = {
  openingThread: { tone: "work", icon: "folder", workingDots: true },
  ready: { tone: "idle", icon: "mic" },
  openingMic: { tone: "work", icon: "mic", workingDots: true },
  recording: { tone: "rec", icon: "record", clock: "recording" },
  saved: { tone: "idle", icon: "saved" },
  transcribing: { tone: "work", icon: "transcribe", workingDots: true },
  sending: { tone: "work", icon: "send", workingDots: true },
  thinking: { tone: "work", icon: "thinking", clock: "thinking" },
  preparingSpeech: { tone: "speak", icon: "volume", workingDots: true },
  reading: { tone: "speak", icon: "volume" },
  paused: { tone: "idle", icon: "pause" },
  needsYou: { tone: "need", icon: "hand" },
  sendFailed: { tone: "need", icon: "alert" },
  readFailed: { tone: "need", icon: "alert" },
  agentFailed: { tone: "need", icon: "alert" },
  offline: { tone: "idle", icon: "offline", workingDots: true },
  liveReady: { tone: "idle", icon: "phone", live: true },
  liveConnecting: { tone: "work", icon: "phone", workingDots: true, live: true },
  liveListening: { tone: "listen", icon: "mic", clock: "live", live: true },
  liveSpeaking: { tone: "speak", icon: "volume", clock: "live", live: true },
  liveMuted: { tone: "idle", icon: "muted", clock: "live", live: true },
  liveFailed: { tone: "need", icon: "alert", live: true },
};

function resolveKind(input: VoiceDisplayInput): VoiceDisplayKind {
  if (input.mode === "write") {
    if (input.openingThread) return "openingThread";
    if (input.recordingPhase === "recording") return "recording";
    if (input.delivery === "opening") return "openingMic";
    if (
      input.delivery === "transcribing" ||
      input.recordingPhase === "transcribing" ||
      input.recordingPhase === "post-processing"
    ) {
      return "transcribing";
    }
    if (input.delivery === "sending") return "sending";
    if (
      input.playback &&
      !input.playback.waiting &&
      (input.messageReading || input.playback.index !== undefined)
    ) {
      return input.playback.requested ? "reading" : "paused";
    }
    if (input.hasSavedRecording && input.hasSendFailure) return "sendFailed";
    if (input.hasSavedRecording) return "saved";
    if (!input.connected) return "offline";
    if (input.pendingRequest) return "needsYou";
    if (input.playback?.waiting) return "preparingSpeech";
    if (input.threadStatus === "working" || input.threadStatus === "waiting") return "thinking";
    if (input.threadStatus === "failed") return "agentFailed";
    return "ready";
  }
  if (input.mode === "live") {
    if (input.livePhase === "error") return "liveFailed";
    if (input.livePhase === "idle") return "liveReady";
    if (input.livePhase === "connected") {
      if (input.liveMuted) return "liveMuted";
      return input.liveSpeaking ? "liveSpeaking" : "liveListening";
    }
    return "liveConnecting";
  }

  // Priority order in read mode:
  // recording > openingMic > transcribing > sending > reading > paused >
  // sendFailed > saved > offline > needsYou > preparingSpeech > thinking > failures > ready
  if (input.openingThread) return "openingThread";
  if (input.recordingPhase === "recording") return "recording";
  if (input.delivery === "opening") return "openingMic";
  if (
    input.delivery === "transcribing" ||
    input.recordingPhase === "transcribing" ||
    input.recordingPhase === "post-processing"
  ) {
    return "transcribing";
  }
  if (input.delivery === "sending") return "sending";
  if (
    input.playback &&
    !input.playback.waiting &&
    (input.messageReading || input.playback.index !== undefined)
  ) {
    return input.playback.requested ? "reading" : "paused";
  }
  if (input.hasSavedRecording && input.hasSendFailure) return "sendFailed";
  if (input.hasSavedRecording) return "saved";
  if (!input.connected) return "offline";
  if (input.pendingRequest) return "needsYou";
  if (input.playback?.waiting && !input.playback.requested) return "paused";
  if (input.playback?.waiting || (!input.messageReading && input.readEnabled && !input.readReady)) {
    return "preparingSpeech";
  }
  if (input.threadStatus === "working" || input.threadStatus === "waiting") return "thinking";
  if (input.hasReadFailure) return "readFailed";
  if (input.threadStatus === "failed") return "agentFailed";
  return "ready";
}

function disabledReasonFor(kind: VoiceDisplayKind, input: VoiceDisplayInput): VoiceDisabledReason {
  if (kind === "recording" || input.canRecord) return null;
  switch (kind) {
    case "openingThread":
      return "openingThread";
    case "openingMic":
      return "openingMic";
    case "transcribing":
    case "sending":
      return "sending";
    case "thinking":
      return "thinking";
    case "needsYou":
      return "needsYou";
    case "offline":
      return "offline";
    default:
      if (!input.connected) return "offline";
      if (input.pendingRequest) return "needsYou";
      if (input.threadStatus === "working" || input.threadStatus === "waiting") return "thinking";
      if (input.dictationAvailable === false) return "unavailable";
      return "busy";
  }
}

export function resolveVoiceDisplayState(input: VoiceDisplayInput): VoiceDisplayState {
  const kind = resolveKind(input);
  const meta = META[kind];
  const reading = kind === "preparingSpeech" || kind === "reading" || kind === "paused";
  const tinted = meta.tone === "rec" || meta.tone === "need" || meta.tone === "listen";
  return {
    kind,
    tone: meta.tone,
    tinted,
    icon: meta.icon,
    workingDots: meta.workingDots === true,
    clock: meta.clock ?? "none",
    savedBadge: reading && input.hasSavedRecording,
    pendingBadge: reading && input.pendingRequest,
    canRecord: kind === "recording" || input.canRecord,
    disabledReason: disabledReasonFor(kind, input),
    live: meta.live === true,
  };
}

export type VoiceTransportSlotId = "prev" | "play" | "red" | "stop" | "next";

export type VoiceTransportAction =
  | "previous"
  | "next"
  | "pause"
  | "replay"
  | "stopPlayback"
  | "record"
  | "cancelRecording"
  | "saveRecording"
  | "deleteSaved"
  | "playSaved"
  | "stopSavedPlayback"
  | "liveStart"
  | "liveEnd"
  | "mute";

export type VoiceTransportIcon =
  | "previous"
  | "next"
  | "play"
  | "pause"
  | "stop"
  | "trash"
  | "mic"
  | "send"
  | "phone"
  | "hangup"
  | "mute"
  | "unmute";

export interface VoiceTransportSlot {
  readonly slot: VoiceTransportSlotId;
  readonly action: VoiceTransportAction;
  readonly icon: VoiceTransportIcon;
  readonly enabled: boolean;
  readonly solid?: boolean;
  readonly halo?: boolean;
  readonly callGo?: boolean;
}

export interface VoiceTransportRow {
  readonly slots: ReadonlyArray<VoiceTransportSlot>;
  readonly callLayout: boolean;
  readonly compactSecondary: VoiceTransportSlot | null;
  readonly compactRed: VoiceTransportSlot;
}

export function resolveVoiceTransportRow(input: {
  readonly display: VoiceDisplayState;
  readonly playback?:
    | {
        readonly requested: boolean;
        readonly waiting: boolean;
        readonly previous: boolean;
        readonly next: boolean;
      }
    | undefined;
  readonly canReplay: boolean;
  readonly savedPlaying: boolean;
  readonly canStartLive: boolean;
  readonly liveConnected: boolean;
  readonly liveStopping: boolean;
  readonly liveMuted: boolean;
}): VoiceTransportRow {
  const { display } = input;
  const kind = display.kind;

  if (display.live) {
    if (kind === "liveReady" || kind === "liveFailed") {
      const red: VoiceTransportSlot = {
        slot: "red",
        action: "liveStart",
        icon: "phone",
        enabled: input.canStartLive,
        callGo: true,
      };
      return {
        slots: [red],
        callLayout: true,
        compactSecondary: null,
        compactRed: red,
      };
    }
    const mute: VoiceTransportSlot = {
      slot: "play",
      action: "mute",
      icon: input.liveMuted ? "unmute" : "mute",
      enabled: input.liveConnected,
    };
    const hangup: VoiceTransportSlot = {
      slot: "red",
      action: "liveEnd",
      icon: "hangup",
      enabled: !input.liveStopping,
    };
    return {
      slots: [mute, hangup],
      callLayout: true,
      compactSecondary:
        kind === "liveListening" || kind === "liveSpeaking" || kind === "liveMuted" ? mute : null,
      compactRed: hangup,
    };
  }

  const hasSaved = kind === "saved" || kind === "sendFailed";
  const reading = kind === "preparingSpeech" || kind === "reading" || kind === "paused";
  const savingStop = kind === "recording" || kind === "openingMic" || kind === "transcribing";

  const prev: VoiceTransportSlot =
    kind === "recording"
      ? { slot: "prev", action: "cancelRecording", icon: "trash", enabled: true }
      : hasSaved
        ? { slot: "prev", action: "deleteSaved", icon: "trash", enabled: true }
        : {
            slot: "prev",
            action: "previous",
            icon: "previous",
            enabled:
              !savingStop &&
              kind !== "sending" &&
              kind !== "openingThread" &&
              input.playback?.previous === true,
          };

  const play: VoiceTransportSlot = hasSaved
    ? {
        slot: "play",
        action: "playSaved",
        icon: input.savedPlaying ? "pause" : "play",
        enabled: true,
      }
    : kind === "ready"
      ? { slot: "play", action: "replay", icon: "play", enabled: input.canReplay }
      : kind === "paused"
        ? { slot: "play", action: "pause", icon: "play", enabled: true }
        : {
            slot: "play",
            action: "pause",
            icon: "pause",
            enabled: kind === "reading" || kind === "preparingSpeech",
          };

  const red: VoiceTransportSlot =
    kind === "recording"
      ? {
          slot: "red",
          action: "record",
          icon: "send",
          enabled: true,
          halo: true,
        }
      : kind === "openingMic"
        ? {
            slot: "red",
            action: "record",
            icon: "mic",
            enabled: false,
            solid: true,
          }
        : {
            slot: "red",
            action: "record",
            icon: "mic",
            enabled: display.canRecord,
          };

  const stop: VoiceTransportSlot = savingStop
    ? { slot: "stop", action: "saveRecording", icon: "stop", enabled: true }
    : input.savedPlaying
      ? { slot: "stop", action: "stopSavedPlayback", icon: "stop", enabled: true }
      : { slot: "stop", action: "stopPlayback", icon: "stop", enabled: reading };

  const next: VoiceTransportSlot = {
    slot: "next",
    action: "next",
    icon: "next",
    enabled: reading && input.playback?.next === true,
  };

  const compactSecondary = savingStop
    ? stop
    : kind === "reading" || kind === "paused"
      ? play
      : null;

  return {
    slots: [prev, play, red, stop, next],
    callLayout: false,
    compactSecondary,
    compactRed: red,
  };
}

export const TRANSIENT_MIN_DISPLAY_MS = 600;

export type TransientDeliveryPhase = "transcribing" | "sending";

export function isTransientDeliveryKind(kind: VoiceDisplayKind): kind is TransientDeliveryPhase {
  return kind === "transcribing" || kind === "sending";
}

/**
 * Holds brief "transcribing" / "sending" phases for at least 600ms so they do not flicker,
 * while immediately yielding to user actions (recording) or failures.
 */
export function resolveTransientHold(input: {
  readonly shown: TransientDeliveryPhase | null;
  readonly shownAtMs: number;
  readonly actual: VoiceDisplayKind;
  readonly nowMs: number;
  readonly minDisplayMs?: number;
}): { readonly effective: VoiceDisplayKind; readonly remainingMs: number } {
  const minMs = input.minDisplayMs ?? TRANSIENT_MIN_DISPLAY_MS;
  if (
    !input.shown ||
    input.actual === input.shown ||
    input.actual === "recording" ||
    input.actual === "openingMic" ||
    input.actual === "sendFailed" ||
    input.actual === "saved" ||
    input.actual === "offline" ||
    input.actual === "needsYou"
  ) {
    return { effective: input.actual, remainingMs: 0 };
  }
  const elapsed = input.nowMs - input.shownAtMs;
  if (elapsed >= minMs) return { effective: input.actual, remainingMs: 0 };
  return { effective: input.shown, remainingMs: minMs - elapsed };
}

export function isoToElapsedRealtimeMs(
  iso: string | null | undefined,
  wallNow: number,
  elapsedNow: number,
): number | undefined {
  if (!iso) return undefined;
  const wallMs = Date.parse(iso);
  if (!Number.isFinite(wallMs)) return undefined;
  const elapsed = Math.max(0, wallNow - wallMs);
  return Math.max(0, elapsedNow - elapsed);
}
