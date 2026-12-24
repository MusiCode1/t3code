import { describe, expect, it } from "vite-plus/test";

import { continuesPress, decidePrimaryPress } from "./primaryButton";
import {
  canSelectMode,
  canSubmitTranscript,
  formatLiveDuration,
  type VoiceControlState,
} from "./voiceControls";

describe("voice controls", () => {
  const thread = { environmentId: "environment", threadId: "thread" };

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
      sameConnection: true,
      focused: true,
      authorized: true,
      blocked: false,
      cancelled: false,
    };
    expect(canSubmitTranscript(input)).toBe(true);
    expect(canSubmitTranscript({ ...input, sameConnection: false })).toBe(false);
    expect(canSubmitTranscript({ ...input, authorized: false })).toBe(false);
    expect(canSubmitTranscript({ ...input, cancelled: true })).toBe(false);
    expect(
      canSubmitTranscript({ ...input, current: { ...thread, environmentId: "elsewhere" } }),
    ).toBe(false);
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
    expect(decidePrimaryPress(reading, true)).toEqual(record);
    expect(decidePrimaryPress(reading, false)).toEqual({ kind: "rejected" });
    expect(decidePrimaryPress(recording, false)).toEqual(record);
  });

  it("treats a held remote button's burst as one press", () => {
    const first = { button: "previous", at: 1000 } as const;
    expect(continuesPress(first, { button: "previous", at: 1200 })).toBe(true);
    expect(continuesPress(first, { button: "previous", at: 5000 })).toBe(false);
    expect(continuesPress(first, { button: "next", at: 1200 })).toBe(false);
  });
});
