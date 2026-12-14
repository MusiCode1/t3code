import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(0);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function setup(writer?: (line: string) => void) {
  const { createReadAloudDiagnostic } = await import("./readAloudDiagnostic");
  const lines: string[] = [];
  const diagnostic = createReadAloudDiagnostic("1", writer ?? ((line) => lines.push(line)))!;
  const capture = diagnostic.begin({ private: "REF_SENTINEL" })!;
  return { createReadAloudDiagnostic, diagnostic, capture, lines };
}
const decode = (line: string) => JSON.parse(line.slice("RA_DIAG ".length));
const size = (lines: string[]) =>
  lines.reduce((bytes, line) => bytes + Buffer.byteLength(line, "utf8"), 0);

describe("bounded local read-aloud diagnostics", () => {
  it("does no work when absent or zero and never claims the process gate on construction", async () => {
    const { createReadAloudDiagnostic } = await import("./readAloudDiagnostic");
    const hook = vi.fn();
    vi.stubGlobal("nativeLoggingHook", hook);
    const before = vi.getTimerCount();
    expect(createReadAloudDiagnostic(undefined)).toBeUndefined();
    expect(createReadAloudDiagnostic("0")).toBeUndefined();
    const unused = createReadAloudDiagnostic("1")!;
    expect(hook).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(before);
    const capture = createReadAloudDiagnostic("1")!.begin({})!;
    expect(hook).toHaveBeenCalledOnce();
    expect(hook.mock.calls[0]?.[0]).toMatch(/^RA_DIAG .*"capture-start".*\n$/);
    expect(hook.mock.calls[0]?.[1]).toBe(1);
    expect(unused.begin({})).toBeUndefined();
    capture.end("closed");
    expect(vi.getTimerCount()).toBe(before);
  });

  it("claims once even without a native hook, with no logging fallback", async () => {
    const { createReadAloudDiagnostic } = await import("./readAloudDiagnostic");
    vi.stubGlobal("nativeLoggingHook", undefined);
    const writer = vi.fn();
    expect(createReadAloudDiagnostic("1")!.begin({})).toBeUndefined();
    expect(createReadAloudDiagnostic("1", writer)!.begin({})).toBeUndefined();
    expect(writer).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("whitelists malformed input, emits ASCII only and releases raw identifiers on close", async () => {
    const h = await setup();
    h.capture.bind("GENERATION_SENTINEL");
    h.capture.bind("SECOND_GENERATION_SENTINEL");
    h.capture.record("item", {
      owner: { secret: "OWNER_SENTINEL" },
      run: "UUID_SENTINEL",
      item: "טקסט_SENTINEL",
      source: "https://PRIVATE_SENTINEL",
      phase: "PREFIX_SENTINEL",
      status: { text: "STATUS_SENTINEL" },
      provenanceKind: "fresh",
      textLength: Number.POSITIVE_INFINITY,
      sequence: Number.NaN,
      cursor: 9e99,
      local: true,
      prefixMatches: "TEXT_SENTINEL",
      // @ts-expect-error Unknown source fields must never be serialized.
      text: "BODY_SENTINEL",
    });
    expect(decode(h.lines[2]!)).toEqual({
      event: "item",
      elapsedMs: 0,
      owner: 1,
      run: 1,
      item: 1,
      cursor: 2147483647,
      local: true,
      provenanceKind: "fresh",
    });
    expect(h.capture.retainedIds).toBe(5);
    h.capture.record("EVENT_SENTINEL" as never);
    h.capture.end("END_SENTINEL" as never);
    expect(h.capture.retainedIds).toBe(0);
    const count = h.lines.length;
    h.capture.record("item", { item: "AFTER_END_SENTINEL" });
    h.capture.end("deadline");
    h.capture.bind("AFTER_END_GENERATION");
    expect(h.lines).toHaveLength(count);
    expect(h.capture.retainedIds).toBe(0);
    expect(h.lines.join("")).not.toContain("SENTINEL");
    expect(h.lines.every((line) => /^[\x00-\x7f]*$/.test(line))).toBe(true);
    expect(h.lines.filter((line) => decode(line).event === "generation")).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reserves exactly one of 512 records and bounds ID retention by accepted fields", async () => {
    const h = await setup();
    for (let index = 0; index < 510; index++) {
      h.capture.record("item", { item: `PRIVATE-${index}` });
    }
    expect(h.lines).toHaveLength(511);
    expect(h.capture.retainedIds).toBe(511);
    h.capture.record("item", { item: "REJECTED_PRIVATE" });
    expect(h.lines).toHaveLength(512);
    expect(decode(h.lines.at(-1)!)).toMatchObject({
      event: "end",
      reason: "records",
      dropped: 1,
      records: 511,
    });
    expect(h.capture.retainedIds).toBe(0);
    const terminal = h.lines.at(-1);
    for (let index = 0; index < 1000; index++) h.capture.record("item", { item: `${index}` });
    expect(h.lines).toHaveLength(512);
    expect(h.lines.at(-1)).toBe(terminal);
    expect(size(h.lines)).toBeLessThanOrEqual(131072);
    expect(h.diagnostic.begin({})).toBeUndefined();
    expect(h.createReadAloudDiagnostic("1", vi.fn())!.begin({})).toBeUndefined();
  });

  it("checks exact emitted UTF-8 bytes before acceptance, retaining all 512 terminal bytes", async () => {
    const h = await setup();
    const fields = {
      boundary: 2147483647,
      cursor: 2147483647,
      sequence: 2147483647,
      createdSequence: 2147483647,
      textLength: 2147483647,
      segmentCount: 2147483647,
      entryCount: 2147483647,
      synchronized: true,
      available: true,
      firstSeen: true,
      local: true,
      streaming: true,
      omitted: true,
      prefixMatches: true,
      completed: true,
      processorCalled: true,
      ownership: true,
      canRequest: true,
      window: true,
      configured: true,
      matches: true,
      source: "socket-snapshot",
      factType: "turn-item.updated",
      provenanceKind: "continuation",
      phase: "partial_answer",
      delivery: "unknown",
      status: "interrupted",
      result: "cancel-item",
      rejectionReason: "synchronization",
    };
    h.capture.record("item", fields);
    const length = Buffer.byteLength(h.lines[1]!, "utf8");
    const first = Buffer.byteLength(h.lines[0]!, "utf8");
    const count = Math.floor((131072 - 512 - first) / length) - 1;
    for (let index = 1; index < count; index++) h.capture.record("item", fields);
    const emptyLength = Buffer.byteLength('RA_DIAG {"event":"item","elapsedMs":0}\n', "utf8");
    const emptyCount = Math.ceil((131072 - 512 - size(h.lines) - length) / emptyLength);
    for (let index = 0; index < emptyCount; index++) h.capture.record("item");
    const exact = { ...fields };
    let shortening = length - (131072 - 512 - size(h.lines));
    for (const field of [
      "boundary",
      "cursor",
      "sequence",
      "createdSequence",
      "textLength",
      "segmentCount",
      "entryCount",
    ] as const) {
      const digits = Math.min(9, shortening);
      exact[field] = 10 ** (9 - digits);
      shortening -= digits;
    }
    expect(shortening).toBe(0);
    h.capture.record("item", exact);
    expect(size(h.lines)).toBe(131072 - 512);
    const accepted = h.lines.length;
    h.capture.record("item", { item: "REJECTED_PRIVATE" });
    expect(decode(h.lines.at(-1)!)).toEqual({
      event: "end",
      elapsedMs: 0,
      reason: "bytes",
      dropped: 1,
      records: accepted,
      bytes: 131072 - 512,
    });
    expect(size(h.lines)).toBeLessThanOrEqual(131072);
    expect(Buffer.byteLength(h.lines.at(-1)!, "utf8")).toBeLessThanOrEqual(512);
    expect(h.capture.retainedIds).toBe(0);
  });

  it("fits the terminal schema for every reason and worst-case saturated counters", async () => {
    for (const reason of [
      "closed",
      "startup-failed",
      "deadline",
      "records",
      "bytes",
      "writer-failed",
    ]) {
      const line = `RA_DIAG ${JSON.stringify({
        event: "end",
        elapsedMs: 2147483647,
        reason,
        dropped: 2147483647,
        records: 511,
        bytes: 131072 - 512,
      })}\n`;
      expect(Buffer.byteLength(line, "utf8")).toBeLessThanOrEqual(123);
    }
    const h = await setup();
    await vi.advanceTimersByTimeAsync(180000);
    expect(decode(h.lines.at(-1)!)).toMatchObject({ event: "end", reason: "deadline", dropped: 0 });
    expect(vi.getTimerCount()).toBe(0);
    h.capture.record("item", { item: "AFTER_DEADLINE" });
    expect(h.lines).toHaveLength(2);
    expect(h.capture.retainedIds).toBe(0);
  });

  it("rejects at the exact deadline even before the delayed timer fires", async () => {
    const h = await setup();
    vi.setSystemTime(180000);
    h.capture.record("item", { item: "REJECTED_AFTER_DEADLINE" });
    expect(h.lines).toHaveLength(2);
    expect(decode(h.lines.at(-1)!)).toMatchObject({
      event: "end",
      elapsedMs: 180000,
      reason: "deadline",
      dropped: 1,
    });
    expect(h.capture.retainedIds).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("isolates writer exceptions, closes once and never recaptures after failure", async () => {
    const writer = vi.fn((_line: string) => {
      throw new Error("PRIVATE_WRITER_FAILURE");
    });
    const h = await setup(writer);
    expect(writer).toHaveBeenCalledTimes(2);
    expect(decode(writer.mock.calls[1]![0]!)).toMatchObject({
      event: "end",
      reason: "writer-failed",
    });
    expect(h.capture.retainedIds).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    h.capture.record("item");
    expect(h.diagnostic.begin({})).toBeUndefined();
    expect(writer).toHaveBeenCalledTimes(2);
  });
});
