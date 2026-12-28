import { describe, expect, it } from "vite-plus/test";

import { phoneRecovery } from "./phoneShare.ts";
import { continuesPress, decidePrimaryPress } from "./primaryButton.ts";
import {
  canOpenVoiceOverlay,
  canSelectMode,
  canSubmitTranscript,
  decideVoiceEvent,
  formatLiveDuration,
  resolveVoiceDispatchMode,
  voiceButtons,
  type VoiceControlState,
} from "./voiceControls.ts";

describe("voice controls", () => {
  const thread = { environmentId: "environment", threadId: "thread" };

  it("only restores a previously accepted share with the original live lease and target", () => {
    const active = {
      owner: thread,
      target: thread,
      previouslyActive: true,
      leaseValid: true,
      connected: true,
      authorized: true,
      stopped: false,
    };
    expect(phoneRecovery(active)).toBe("restore");
    expect(phoneRecovery({ ...active, connected: false, authorized: false })).toBe("wait");
    for (const change of [
      { owner: null },
      { owner: { ...thread, environmentId: "other" } },
      { owner: { ...thread, threadId: "other" } },
      { previouslyActive: false },
      { leaseValid: false },
      { stopped: true },
      { authorized: false },
    ])
      expect(phoneRecovery({ ...active, ...change })).toBe("stop");
  });

  it("calculates Live duration from the original connection without intermediate ticks", () => {
    expect(formatLiveDuration(1234, 1234)).toBe("0:00");
    expect(formatLiveDuration(1234, 72_233)).toBe("1:10");
  });

  it("requires stopping the current microphone owner before switching mode", () => {
    expect(
      canSelectMode(
        { mode: "live", liveBusy: true, recordingBusy: false, canRead: true, canLive: true },
        "read",
      ),
    ).toBe(false);
    expect(
      canSelectMode(
        { mode: "read", liveBusy: false, recordingBusy: true, canRead: true, canLive: true },
        "write",
      ),
    ).toBe(false);
  });

  it("invalidates a transcript when its destination, connection or permission changes", () => {
    const input = {
      started: thread,
      current: thread,
      connected: true,
      focused: true,
      authorized: true,
      blocked: false,
      cancelled: false,
    };
    expect(canSubmitTranscript(input)).toBe(true);
    expect(canSubmitTranscript({ ...input, connected: false })).toBe(false);
    expect(canSubmitTranscript({ ...input, authorized: false })).toBe(false);
    expect(canSubmitTranscript({ ...input, cancelled: true })).toBe(false);
    expect(
      canSubmitTranscript({ ...input, current: { ...thread, environmentId: "elsewhere" } }),
    ).toBe(false);
  });

  it("steers or queues a follow-up based on the current turn at delivery", () => {
    const running = {
      activeThreadBusy: true,
      setupRunning: false,
      canSteerActiveTurn: true,
      followUpBehavior: "steer",
    } as const;
    expect(resolveVoiceDispatchMode({ ...running, activeThreadBusy: false })).toBe("start");
    expect(resolveVoiceDispatchMode(running)).toBe("steer");
    expect(resolveVoiceDispatchMode({ ...running, setupRunning: true })).toBe("queue");
    expect(resolveVoiceDispatchMode({ ...running, canSteerActiveTurn: false })).toBe("queue");
    expect(resolveVoiceDispatchMode({ ...running, followUpBehavior: "queue" })).toBe("queue");
  });

  it("lets the primary button finish a background recording but not open the microphone", () => {
    const reading: VoiceControlState = {
      mode: "read",
      liveBusy: false,
      recordingBusy: false,
      canRead: true,
      canLive: false,
      permitted: true,
      blocked: false,
      liveBlocked: false,
      audioInputBusy: false,
      canStartLive: false,
      liveConnected: false,
      liveStopping: false,
      muted: false,
      recording: false,
      recordingPreparing: false,
      recordingSending: false,
      canRecord: true,
      readEnabled: true,
      floating: false,
      overlayOpening: false,
    };
    const recording = { ...reading, recording: true, recordingBusy: true, audioInputBusy: true };
    const record = { kind: "run", action: "record" };
    const thinking = { ...reading, liveBlocked: true };
    expect(decidePrimaryPress(thinking, true)).toEqual(record);
    expect(decideVoiceEvent(thinking, { type: "control", action: "record" })).toEqual([
      "startRecording",
    ]);
    expect(decidePrimaryPress({ ...thinking, blocked: true }, true)).toEqual({ kind: "rejected" });
    const live = voiceButtons({ ...thinking, mode: "live", canLive: true, canStartLive: true });
    expect(live).toMatchObject([{ action: "liveStart", enabled: false }]);
    expect(decidePrimaryPress(reading, true)).toEqual(record);
    expect(decidePrimaryPress(reading, false)).toEqual({ kind: "rejected" });
    expect(decidePrimaryPress(recording, false)).toEqual(record);
    for (const action of ["previous", "next"] as const) {
      expect(
        decideVoiceEvent(
          { ...recording, playback: { requested: true, previous: true, next: true } },
          { type: "control", action },
        ),
      ).toEqual([]);
    }
  });

  it("treats a held remote button's burst as one press", () => {
    const first = { button: "previous", at: 1000 } as const;
    expect(continuesPress(first, { button: "previous", at: 1200 })).toBe(true);
    expect(continuesPress(first, { button: "previous", at: 5000 })).toBe(false);
    expect(continuesPress(first, { button: "next", at: 1200 })).toBe(false);
  });

  it("allows opening the floating overlay in write mode and keeps it open when switching to write", () => {
    const writing: VoiceControlState = {
      mode: "write",
      liveBusy: false,
      recordingBusy: false,
      canRead: true,
      canLive: false,
      permitted: true,
      blocked: false,
      liveBlocked: false,
      audioInputBusy: false,
      canStartLive: false,
      liveConnected: false,
      liveStopping: false,
      muted: false,
      recording: false,
      recordingPreparing: false,
      recordingSending: false,
      canRecord: false,
      readEnabled: false,
      floating: false,
      overlayOpening: false,
    };
    expect(canOpenVoiceOverlay(writing)).toBe(true);
    expect(
      decideVoiceEvent(
        { ...writing, mode: "read", floating: true },
        { type: "select", mode: "write" },
      ),
    ).not.toContain("stopOverlay");
    expect(
      decideVoiceEvent({ ...writing, mode: "read", floating: true }, { type: "end" }),
    ).toContain("stopOverlay");
  });
});
