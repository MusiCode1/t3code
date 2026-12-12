import { expect, it, vi } from "vite-plus/test";
import { retryVoiceStop } from "./codexRealtimeVoiceStop";

it("retries an unanswered stop with a fresh signal after transport recovers", async () => {
  vi.useFakeTimers();
  try {
    const stop = vi
      .fn<(signal: AbortSignal) => Promise<boolean>>()
      .mockImplementationOnce(
        (signal) =>
          new Promise((resolve) =>
            signal.addEventListener("abort", () => resolve(false), { once: true }),
          ),
      )
      .mockResolvedValueOnce(true);
    const stopped = retryVoiceStop(stop);
    await vi.advanceTimersByTimeAsync(6_000);
    await expect(stopped).resolves.toBe(true);
    expect(stop.mock.calls.map(([signal]) => signal.aborted)).toEqual([true, false]);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
