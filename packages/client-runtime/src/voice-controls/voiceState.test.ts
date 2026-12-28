import { describe, expect, it } from "vite-plus/test";

import {
  resolveTransientHold,
  resolveVoiceDisplayState,
  resolveVoiceTransportRow,
  type VoiceDisplayInput,
} from "./voiceState.ts";

const base: VoiceDisplayInput = {
  mode: "read",
  connected: true,
  pendingRequest: false,
  threadStatus: "ready",
  recordingPhase: "idle",
  delivery: null,
  hasSavedRecording: false,
  hasSendFailure: false,
  hasReadFailure: false,
  readEnabled: true,
  readReady: true,
  messageReading: false,
  playback: undefined,
  canRecord: true,
  livePhase: "idle",
  liveMuted: false,
  liveSpeaking: false,
};

describe("voiceState", () => {
  it("resolves priority order cleanly when multiple signals overlap", () => {
    const readingPlayback = {
      requested: true,
      waiting: false,
      previous: true,
      next: true,
      index: 1,
      count: 4,
    };

    // Recording beats reading, saved recording, offline, and pending request
    expect(
      resolveVoiceDisplayState({
        ...base,
        recordingPhase: "recording",
        playback: readingPlayback,
        hasSavedRecording: true,
        hasSendFailure: true,
        pendingRequest: true,
        connected: false,
      }).kind,
    ).toBe("recording");

    // Reading beats saved failure and thinking, and carries the saved badge
    const readingWithSaved = resolveVoiceDisplayState({
      ...base,
      playback: readingPlayback,
      hasSavedRecording: true,
      hasSendFailure: true,
      threadStatus: "working",
    });
    expect(readingWithSaved.kind).toBe("reading");
    expect(readingWithSaved.savedBadge).toBe(true);
    expect(readingWithSaved.tinted).toBe(false);

    // Send failure beats offline and pending request
    const failed = resolveVoiceDisplayState({
      ...base,
      hasSavedRecording: true,
      hasSendFailure: true,
      connected: false,
      pendingRequest: true,
    });
    expect(failed.kind).toBe("sendFailed");
    expect(failed.tinted).toBe(true);

    // Saved recording without failure resolves to saved (untinted)
    const saved = resolveVoiceDisplayState({
      ...base,
      hasSavedRecording: true,
      hasSendFailure: false,
    });
    expect(saved.kind).toBe("saved");
    expect(saved.tinted).toBe(false);

    // Offline beats pending request and thinking
    expect(
      resolveVoiceDisplayState({
        ...base,
        connected: false,
        pendingRequest: true,
        threadStatus: "working",
      }).kind,
    ).toBe("offline");

    // Pending request beats preparingSpeech and thinking
    const needs = resolveVoiceDisplayState({
      ...base,
      pendingRequest: true,
      threadStatus: "working",
      playback: { ...readingPlayback, waiting: true },
    });
    expect(needs.kind).toBe("needsYou");
    expect(needs.tinted).toBe(true);

    // Preparing speech beats thinking
    expect(
      resolveVoiceDisplayState({
        ...base,
        threadStatus: "working",
        playback: { ...readingPlayback, waiting: true },
      }).kind,
    ).toBe("preparingSpeech");

    // Thinking beats read failure and agent failure
    const thinking = resolveVoiceDisplayState({
      ...base,
      threadStatus: "working",
      hasReadFailure: true,
      canRecord: false,
    });
    expect(thinking.kind).toBe("thinking");

    // Write mode ignores auto readFailure while still reflecting manual playback and text lifecycle
    expect(
      resolveVoiceDisplayState({
        ...base,
        mode: "write",
        hasReadFailure: true,
      }).kind,
    ).toBe("ready");
    expect(
      resolveVoiceDisplayState({
        ...base,
        mode: "write",
        playback: readingPlayback,
      }).kind,
    ).toBe("reading");
    expect(
      resolveVoiceDisplayState({
        ...base,
        mode: "write",
        delivery: "sending",
      }).kind,
    ).toBe("sending");
    expect(
      resolveVoiceDisplayState({
        ...base,
        mode: "write",
        threadStatus: "working",
      }).kind,
    ).toBe("thinking");
    expect(thinking.clock).toBe("thinking");
    expect(thinking.disabledReason).toBe("thinking");
  });

  it("keeps the microphone available while thinking and prioritizes recording immediately", () => {
    const working = { ...base, threadStatus: "working" } as const;
    const display = resolveVoiceDisplayState(working);
    expect(display).toMatchObject({ kind: "thinking", canRecord: true, disabledReason: null });
    const row = resolveVoiceTransportRow({
      display,
      canReplay: false,
      savedPlaying: false,
      canStartLive: false,
      liveConnected: false,
      liveStopping: false,
      liveMuted: false,
    });
    expect(row.compactRed).toMatchObject({ action: "record", icon: "mic", enabled: true });
    expect(row.slots).toContainEqual(row.compactRed);
    expect(resolveVoiceDisplayState({ ...working, recordingPhase: "recording" }).kind).toBe(
      "recording",
    );
  });

  it("shows the thread status when the playback queue has no current segment", () => {
    const playback = { requested: true, waiting: false, previous: false, next: false };
    expect(resolveVoiceDisplayState({ ...base, playback }).kind).toBe("ready");
    for (const threadStatus of ["ready", "working"] as const) {
      const history = { ...playback, previous: true };
      const row = resolveVoiceTransportRow({
        display: resolveVoiceDisplayState({ ...base, threadStatus, playback: history }),
        playback: history,
        canReplay: false,
        savedPlaying: false,
        canStartLive: false,
        liveConnected: false,
        liveStopping: false,
        liveMuted: false,
      });
      expect(row.slots[0]).toMatchObject({ action: "previous", enabled: true });
    }
    expect(
      resolveVoiceDisplayState({
        ...base,
        threadStatus: "working",
        playback: { ...playback, previous: true },
      }).kind,
    ).toBe("thinking");
    expect(
      resolveVoiceDisplayState({
        ...base,
        hasSavedRecording: true,
        hasSendFailure: true,
        playback,
      }).kind,
    ).toBe("sendFailed");
  });

  it("tints the surface only when the microphone is open or the user is needed", () => {
    const tintedKinds = new Set([
      "recording",
      "needsYou",
      "sendFailed",
      "readFailed",
      "agentFailed",
      "liveListening",
      "liveFailed",
    ]);
    const cases: ReadonlyArray<Partial<VoiceDisplayInput>> = [
      { openingThread: true },
      {},
      { delivery: "opening" },
      { recordingPhase: "recording" },
      { hasSavedRecording: true },
      { delivery: "transcribing" },
      { delivery: "sending" },
      { threadStatus: "working" },
      { readReady: false },
      { playback: { requested: true, waiting: false, previous: false, next: false, index: 0 } },
      { playback: { requested: false, waiting: false, previous: false, next: false, index: 0 } },
      { pendingRequest: true },
      { hasSavedRecording: true, hasSendFailure: true },
      { hasReadFailure: true },
      { threadStatus: "failed" },
      { connected: false },
      { mode: "live", livePhase: "idle" },
      { mode: "live", livePhase: "connecting" },
      { mode: "live", livePhase: "connected" },
      { mode: "live", livePhase: "connected", liveSpeaking: true },
      { mode: "live", livePhase: "connected", liveMuted: true },
      { mode: "live", livePhase: "error" },
    ];
    for (const patch of cases) {
      const state = resolveVoiceDisplayState({ ...base, ...patch });
      expect(state.tinted, `kind=${state.kind}`).toBe(tintedKinds.has(state.kind));
    }
  });

  it("builds a fixed 5-slot LTR transport row in read mode and a 1/2-slot row in live mode", () => {
    const recDisplay = resolveVoiceDisplayState({ ...base, recordingPhase: "recording" });
    const recRow = resolveVoiceTransportRow({
      display: recDisplay,
      canReplay: false,
      savedPlaying: false,
      canStartLive: false,
      liveConnected: false,
      liveStopping: false,
      liveMuted: false,
    });
    expect(recRow.callLayout).toBe(false);
    expect(recRow.slots.map((s) => `${s.slot}:${s.action}:${s.enabled}`)).toEqual([
      "prev:cancelRecording:true",
      "play:pause:false",
      "red:record:true",
      "stop:saveRecording:true",
      "next:next:false",
    ]);
    expect(recRow.slots[2]?.halo).toBe(true);
    expect(recRow.compactSecondary?.action).toBe("saveRecording");

    const openingDisplay = resolveVoiceDisplayState({
      ...base,
      delivery: "opening",
      canRecord: false,
    });
    const openingRow = resolveVoiceTransportRow({
      display: openingDisplay,
      canReplay: false,
      savedPlaying: false,
      canStartLive: false,
      liveConnected: false,
      liveStopping: false,
      liveMuted: false,
    });
    expect(openingRow.slots[2]?.solid).toBe(true);
    expect(openingRow.slots[2]?.enabled).toBe(false);
    expect(openingRow.slots[3]?.action).toBe("saveRecording");

    const liveReady = resolveVoiceDisplayState({ ...base, mode: "live", livePhase: "idle" });
    const liveReadyRow = resolveVoiceTransportRow({
      display: liveReady,
      canReplay: false,
      savedPlaying: false,
      canStartLive: true,
      liveConnected: false,
      liveStopping: false,
      liveMuted: false,
    });
    expect(liveReadyRow.callLayout).toBe(true);
    expect(liveReadyRow.slots).toHaveLength(1);
    expect(liveReadyRow.slots[0]?.callGo).toBe(true);
    expect(liveReadyRow.compactSecondary).toBeNull();

    const liveActive = resolveVoiceDisplayState({ ...base, mode: "live", livePhase: "connected" });
    const liveActiveRow = resolveVoiceTransportRow({
      display: liveActive,
      canReplay: false,
      savedPlaying: false,
      canStartLive: false,
      liveConnected: true,
      liveStopping: false,
      liveMuted: false,
    });
    expect(liveActiveRow.slots.map((s) => `${s.action}:${s.icon}`)).toEqual([
      "mute:mute",
      "liveEnd:hangup",
    ]);
    expect(liveActiveRow.compactSecondary?.action).toBe("mute");
  });

  it("holds transient delivery states for 600ms without delaying failures or recording", () => {
    expect(
      resolveTransientHold({
        shown: "transcribing",
        shownAtMs: 1000,
        actual: "thinking",
        nowMs: 1200,
      }),
    ).toEqual({ effective: "transcribing", remainingMs: 400 });

    expect(
      resolveTransientHold({
        shown: "transcribing",
        shownAtMs: 1000,
        actual: "thinking",
        nowMs: 1650,
      }),
    ).toEqual({ effective: "thinking", remainingMs: 0 });

    expect(
      resolveTransientHold({
        shown: "transcribing",
        shownAtMs: 1000,
        actual: "sendFailed",
        nowMs: 1100,
      }),
    ).toEqual({ effective: "sendFailed", remainingMs: 0 });
  });

  it("reports unavailable when dictation is not configured on the environment", () => {
    const state = resolveVoiceDisplayState({
      ...base,
      canRecord: false,
      dictationAvailable: false,
    });
    expect(state.kind).toBe("ready");
    expect(state.disabledReason).toBe("unavailable");
  });
});
