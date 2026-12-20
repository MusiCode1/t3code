import { describe, expect, it } from "vite-plus/test";

import { canSelectMode, canSubmitTranscript, formatLiveDuration } from "./voiceControls";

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
});
