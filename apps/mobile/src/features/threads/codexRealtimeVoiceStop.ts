export async function retryVoiceStop(stop: (signal: AbortSignal) => Promise<boolean>) {
  for (const delay of [0, 1_000, 2_000, 4_000]) {
    if (delay > 0) await new Promise<void>((resolve) => setTimeout(resolve, delay));
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5_000);
    try {
      if (await stop(controller.signal)) return true;
    } catch {
      // The next attempt uses the same call ID, including after an unknown RPC outcome.
    } finally {
      clearTimeout(timeout);
    }
  }
  return false;
}
