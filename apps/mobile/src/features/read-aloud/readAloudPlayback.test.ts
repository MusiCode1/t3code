import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  CloudTtsError,
  CloudTtsInputError,
  CloudTtsRateLimitError,
  CloudTtsTimeoutError,
  CloudTtsUnavailableError,
} from "@t3tools/contracts/cloudTts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  createReadAloudPlayback,
  type ReadAloudNativeEvent,
  type ReadAloudPlaybackState,
} from "./readAloudPlayback";
import { readAloudFailure, validateReadAloudMp3 } from "./readAloudFailure";
import type { ReadAloudSegment } from "./readAloudText";
import { createReadAloudTextProcessor } from "./readAloudText";

const labels = { codeBlock: "Code", codeBlockWithLang: () => "Code", image: "Image", link: "Link" };
const mp3 = new Uint8Array(
  Buffer.from(
    "//uQxAADwAABpAAAACAAADSAAAAETEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//uSxDkDwAABpAAAACAAADSAAAAEVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/7ksQ5A8AAAaQAAAAgAAA0gAAABFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVU=",
    "base64",
  ),
);
function deferred<A>() {
  let resolve!: (value: A) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<A>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const flush = () => vi.advanceTimersByTimeAsync(0);
function fixture(
  options: {
    missing?: Set<string>;
    delayedWrite?: boolean;
    delayedDetach?: boolean;
    stream?: NonNullable<Parameters<typeof createReadAloudPlayback>[0]["stream"]>;
  } = {},
) {
  const events: string[] = [];
  const requests: Array<
    ReturnType<typeof deferred<Uint8Array>> & { signal: AbortSignal; text: string }
  > = [];
  const writes: Array<ReturnType<typeof deferred<void>> & { uri: string }> = [];
  const detach = deferred<void>();
  const failures: ReturnType<typeof readAloudFailure>[] = [];
  const states: ReadAloudPlaybackState[] = [];
  let listener: ((event: ReadAloudNativeEvent) => void) | undefined;
  let owner = true;
  let nativeRevision = 0;
  let nativeRequested = false;
  const playback = createReadAloudPlayback({
    generation: "generation",
    ref: { environmentId: EnvironmentId.make("one"), threadId: ThreadId.make("thread") },
    provider: "elevenlabs",
    owns: () => owner,
    canRequest: () => true,
    native: {
      add(uri) {
        events.push(`add:${uri}`);
      },
      select(index) {
        events.push(`select:${index}`);
      },
      remove: async (index) => {
        events.push(`remove:${index}`);
      },
      arm(requested, revision) {
        nativeRequested = requested;
        nativeRevision = revision;
      },
      requestPlay(requested, revision) {
        nativeRevision = revision;
        nativeRequested = requested;
        events.push(`intent:${requested}:${revision}`);
      },
      continueRequested() {
        events.push(`continue:${nativeRequested}`);
      },
      listen(next) {
        listener = next;
        return () => {
          events.push("unlisten");
          listener = undefined;
        };
      },
      async detach() {
        events.push("detach-start");
        if (options.delayedDetach) await detach.promise;
        events.push("detached");
      },
    },
    synthesize(text, signal) {
      const request = { ...deferred<Uint8Array>(), signal, text };
      requests.push(request);
      signal.addEventListener("abort", () => request.reject(signal.reason), { once: true });
      return request.promise;
    },
    ...(options.stream
      ? {
          stream: options.stream,
          async openStream() {
            return {
              uri: "t3-read-aloud://audio/fixture.mp3",
              async append(bytes: Uint8Array) {
                events.push(`append:${bytes.length}`);
              },
              async finish() {
                events.push("stream-finished");
              },
              remove() {
                events.push("stream-deleted");
              },
            };
          },
        }
      : {}),
    async write() {
      const write = { ...deferred<void>(), uri: `file://${writes.length}.mp3` };
      writes.push(write);
      if (options.delayedWrite) await write.promise;
      events.push(`written:${write.uri}`);
      return {
        uri: write.uri,
        exists: () => !options.missing?.has(write.uri),
        remove() {
          events.push(`delete:${write.uri}`);
        },
      };
    },
    now: Date.now,
    schedule(callback, delay) {
      const timer = setTimeout(callback, delay);
      return () => clearTimeout(timer);
    },
    changed: (state) => states.push(state),
    failed: (failure) => failures.push(failure),
  });
  const text = createReadAloudTextProcessor({ locale: "en", labels });
  const segments = (itemId: string, value: string) => {
    const result = text.update({ itemId, text: value, completed: true });
    if (result.kind !== "segments") throw new Error("Expected segments");
    return result.segments;
  };
  const accept = (segment: ReadAloudSegment) =>
    playback.accept({ kind: "segment", generation: "generation", segment });
  expect(events).not.toContain("intent:true:1");
  events.length = 0;
  return {
    playback,
    events,
    requests,
    writes,
    failures,
    states,
    accept,
    segments,
    event: (
      event:
        | Extract<ReadAloudNativeEvent, { kind: "intent" | "navigation" }>
        | Omit<Extract<ReadAloudNativeEvent, { kind: "state" }>, "revision">,
    ) => {
      if (event.kind === "intent" && event.revision >= nativeRevision)
        nativeRequested = event.requested;
      listener?.({ revision: nativeRevision, ...event });
    },
    captureIntent(requested: boolean) {
      nativeRequested = requested;
      return { kind: "intent" as const, requested, revision: nativeRevision };
    },
    revoke() {
      owner = false;
    },
    detach,
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("read-aloud HTTP/file/native playlist", () => {
  it("removes only the evicted segment of a multi-segment reply", async () => {
    const missing = new Set<string>();
    const h = fixture({ missing });
    for (const segment of h.segments("item", "First complete sentence. Second complete sentence."))
      h.accept(segment);
    h.requests[0]!.resolve(mp3);
    await flush();
    h.requests[1]!.resolve(mp3);
    await flush();
    h.event({ kind: "state", uri: "file://1.mp3", automatic: true, ended: false, failed: false });
    missing.add("file://0.mp3");
    h.playback.navigate(-1);
    await h.playback.settled;
    expect(h.states.at(-1)).toMatchObject({
      index: 0,
      count: 1,
      previous: false,
      currentText: "Second complete sentence.",
    });
    expect(h.events).not.toContain("remove:1");
    expect(h.requests).toHaveLength(2);
    await h.playback.dispose();
  });

  it("replays the final two segments through the origin before a new update", async () => {
    const h = fixture();
    const state = (n: number, ended = false) =>
      h.event({
        kind: "state",
        uri: `file://${n}.mp3`,
        automatic: !ended,
        ended,
        failed: false,
      });
    h.playback.setHeld(true);
    h.playback.setHeld(false);
    expect(h.events).toEqual([]);
    for (const n of [0, 1, 2]) {
      h.accept(h.segments(String(n), `This is sentence number ${n}.`)[0]!);
      h.requests[n]!.resolve(mp3);
      await flush();
      state(n, true);
    }
    h.playback.clear(true);
    await h.playback.settled;
    const previous = {
      kind: "navigation",
      revision: 5,
      operation: 1,
      command: "controller",
      direction: -1,
    } as const;
    h.event(previous);
    h.event(previous);
    expect(h.states.at(-1)?.index).toBe(2);
    h.playback.navigate(-1);
    state(2, true);
    expect(h.states.at(-1)?.index).toBe(1);
    h.accept(h.segments("more", "A later update.")[0]!);
    state(2);
    await flush();
    h.requests[3]!.resolve(mp3);
    await flush();
    state(3);
    expect(h.states.at(-1)?.currentText).toBe("A later update.");
    expect(h.requests).toHaveLength(4);
    await h.playback.dispose();
  });

  it("detaches the oldest source before deleting it and retains 64 replay targets", async () => {
    const h = fixture();
    for (let n = 0; n < 65; n++) {
      h.accept(h.segments(String(n), `This is sentence number ${n}.`)[0]!);
      h.requests[n]!.resolve(mp3);
      await flush();
      h.event({ kind: "state", uri: `file://${n}.mp3`, ended: true, failed: false });
      await h.playback.settled;
    }
    expect(h.events.indexOf("remove:0")).toBeGreaterThan(-1);
    expect(h.events.indexOf("delete:file://0.mp3")).toBeGreaterThan(h.events.indexOf("remove:0"));
    h.playback.navigate(-1);
    expect(h.states.at(-1)).toMatchObject({
      index: 63,
      count: 64,
      currentText: "This is sentence number 64.",
    });
    await h.playback.dispose();
  });

  it("silences the previous selection while waiting for the next file", async () => {
    const h = fixture();
    for (const segment of h.segments("reply", "First complete sentence. Second complete sentence."))
      h.accept(segment);
    h.requests[0]!.resolve(mp3);
    await flush();
    expect(h.states.at(-1)?.next).toBe(true);
    h.playback.navigate(1);
    expect(h.states.at(-1)).toMatchObject({ waiting: true, next: false, previous: true });
    h.playback.navigate(-1);
    h.requests[1]!.resolve(mp3);
    await flush();
    expect(h.states.at(-1)?.index).toBe(0);
    expect(h.requests).toHaveLength(2);
    await h.playback.dispose();
  });

  it.each([false, true])(
    "attaches the progressive source before its tail (cancel=%s)",
    async (cancel) => {
      const tail = deferred<void>();
      let networkSignal: AbortSignal | undefined;
      const h = fixture({
        async stream(_text, signal, canSend, append) {
          networkSignal = signal;
          await append(mp3.slice(0, 417));
          await tail.promise;
          if (canSend()) await append(mp3.slice(417));
        },
      });
      h.accept(h.segments("first", "The first segment.")[0]!);
      await flush();
      expect(h.events).toContain("add:t3-read-aloud://audio/fixture.mp3");
      expect(h.events).toContain("select:0");
      expect(h.events).toContain("append:417");
      expect(h.events).not.toContain("stream-finished");
      expect(h.requests).toHaveLength(0);
      if (cancel) await h.playback.dispose();
      tail.resolve();
      await flush();
      if (cancel) {
        expect(networkSignal?.aborted).toBe(true);
        expect(h.events.filter((event) => event.startsWith("append:"))).toEqual(["append:417"]);
        expect(h.events).toContain("stream-deleted");
      } else {
        expect(h.events).toContain("stream-finished");
        await h.playback.dispose();
      }
    },
  );

  it.each(["first-ready", "late-next", "navigate"] as const)(
    "preserves native Pause before its delayed event across %s",
    async (phase) => {
      const h = fixture();
      try {
        for (const segment of h.segments(
          "item",
          "First complete sentence. Second complete sentence.",
        ))
          h.accept(segment);
        if (phase !== "first-ready") {
          h.requests[0]!.resolve(mp3);
          await flush();
        }
        if (phase === "navigate") {
          h.requests[1]!.resolve(mp3);
          await flush();
        }
        const pause = h.captureIntent(false);
        const before = h.events.length;
        if (phase === "first-ready") h.requests[0]!.resolve(mp3);
        else if (phase === "late-next") {
          h.event({ kind: "state", uri: "file://0.mp3", ended: true, failed: false });
          h.requests[1]!.resolve(mp3);
        } else h.playback.navigate(1);
        await flush();
        expect(
          h.events
            .slice(before)
            .some((event) => event.startsWith("intent:true:") || event === "continue:true"),
        ).toBe(false);
        h.event(pause);
        expect(h.states.at(-1)?.requested).toBe(false);
      } finally {
        await h.playback.dispose();
      }
    },
  );

  it("admits current then next only after complete MP3, and attaches in reservation order", async () => {
    const h = fixture({ delayedWrite: true });
    for (const segment of h.segments(
      "item",
      "First complete sentence. Second complete sentence. Third complete sentence.",
    ))
      h.accept(segment);
    expect(h.requests.map((request) => request.text)).toEqual(["First complete sentence."]);
    h.requests[0]!.resolve(mp3);
    await flush();
    expect(h.requests).toHaveLength(2);
    h.requests[1]!.resolve(mp3);
    await flush();
    h.writes[1]!.resolve();
    await flush();
    expect(h.events.filter((event) => event.startsWith("add:"))).toEqual([]);
    h.writes[0]!.resolve();
    await flush();
    expect(h.events.filter((event) => event.startsWith("add:"))).toEqual([
      "add:file://0.mp3",
      "add:file://1.mp3",
    ]);
    expect(h.requests).toHaveLength(2);
    h.event({ kind: "state", uri: "file://1.mp3", automatic: true, ended: false, failed: false });
    expect(h.requests).toHaveLength(3);
    await h.playback.dispose();
    expect(h.requests[2]!.signal.aborted).toBe(true);
    expect(h.events.indexOf("detached")).toBeLessThan(h.events.indexOf("delete:file://0.mp3"));
    expect(h.events.filter((event) => event.startsWith("delete:"))).toHaveLength(2);
  });

  it("keeps Pause through fetch, late append, natural end and same-index Previous until Play", async () => {
    const h = fixture();
    for (const segment of h.segments("item", "First complete sentence. Second complete sentence."))
      h.accept(segment);
    h.playback.setRequested(false);
    h.requests[0]!.resolve(mp3);
    await flush();
    expect(h.events.filter((event) => event.startsWith("intent:true"))).toHaveLength(0);
    h.event({ kind: "state", uri: "file://0.mp3", ended: true, failed: false });
    expect(h.requests).toHaveLength(1);
    h.playback.navigate(-1);
    expect(h.events.filter((event) => event.startsWith("select:"))).toEqual([
      "select:0",
      "select:0",
    ]);
    h.event({ kind: "intent", requested: true, revision: 0 });
    expect(h.states.at(-1)?.requested).toBe(false);
    h.playback.setRequested(true);
    expect(h.events.at(-1)).toMatch(/^intent:true:/);
    await h.playback.dispose();
  });

  it("honors native Pause during buffering and resumes a late segment after end only with Play intent", async () => {
    const h = fixture();
    for (const segment of h.segments("item", "First complete sentence. Second complete sentence."))
      h.accept(segment);
    h.requests[0]!.resolve(mp3);
    await flush();
    h.event({ kind: "intent", requested: false, revision: 2 });
    h.event({ kind: "state", uri: "file://0.mp3", ended: true, failed: false });
    h.requests[1]!.resolve(mp3);
    await flush();
    expect(h.events.at(-1)).toBe("continue:false");
    h.playback.setRequested(true);
    h.event({ kind: "state", uri: "file://1.mp3", ended: true, failed: false });
    expect(h.states.at(-1)?.index).toBeUndefined();
    for (const segment of h.segments("next-item", "A late third sentence.")) h.accept(segment);
    h.requests[2]!.resolve(mp3);
    await flush();
    expect(h.events.at(-1)).toBe("continue:true");
    await h.playback.dispose();
  });

  it("cancels only rewritten item's ranges and detaches its sources before deletion", async () => {
    const h = fixture();
    for (const segment of h.segments(
      "rewrite",
      "First complete sentence. Second complete sentence.",
    ))
      h.accept(segment);
    for (const segment of h.segments("other", "Another reply.")) h.accept(segment);
    h.requests[0]!.resolve(mp3);
    await flush();
    h.playback.accept({ kind: "cancel-item", generation: "generation", itemId: "rewrite" });
    await flush();
    expect(h.requests[1]!.signal.aborted).toBe(true);
    expect(h.requests[2]!.text).toBe("Another reply.");
    expect(h.events.indexOf("remove:0")).toBeLessThan(h.events.indexOf("delete:file://0.mp3"));
    expect(h.failures).toEqual([]);
    await h.playback.dispose();
  });

  it("clears pending audio and starts a later reply only if playback was requested", async () => {
    const h = fixture();
    expect(h.states.at(-1)?.waiting).toBe(false);
    for (const segment of h.segments("first", "First complete answer. Another sentence."))
      h.accept(segment);
    h.playback.setRequested(false);
    expect(h.states.at(-1)?.waiting).toBe(true);
    const previous = h.requests[0]!;
    h.playback.clear();
    expect(previous.signal.aborted).toBe(true);
    previous.resolve(mp3);
    await h.playback.settled;
    await flush();
    expect(h.states.at(-1)?.waiting).toBe(false);
    for (const segment of h.segments("later", "A later answer.")) h.accept(segment);
    expect(h.requests).toHaveLength(1);
    h.playback.setRequested(true);
    expect(h.requests.at(-1)?.text).toBe("A later answer.");
    expect(h.states.at(-1)?.waiting).toBe(true);
    h.requests.at(-1)!.resolve(mp3);
    await flush();
    expect(h.events.filter((event) => event.startsWith("add:"))).toEqual(["add:file://0.mp3"]);
    expect(h.events.at(-1)).toBe("continue:true");
    expect(h.states.at(-1)?.waiting).toBe(true);
    h.event({ kind: "state", uri: "file://0.mp3", ended: false, failed: false, playing: true });
    expect(h.states.at(-1)?.waiting).toBe(false);
    await h.playback.dispose();
  });

  it("never publishes a late write after owner loss and waits for detach before deleting attached files", async () => {
    const h = fixture({ delayedWrite: true, delayedDetach: true });
    for (const segment of h.segments("item", "First complete sentence. Second complete sentence."))
      h.accept(segment);
    h.requests[0]!.resolve(mp3);
    await flush();
    h.writes[0]!.resolve();
    await flush();
    h.requests[1]!.resolve(mp3);
    await flush();
    h.revoke();
    const disposed = h.playback.dispose();
    expect(h.events.at(-1)).toMatch(/^intent:false:/);
    expect(h.events).not.toContain("detached");
    await flush();
    expect(h.events).not.toContain("delete:file://0.mp3");
    h.writes[1]!.resolve();
    await flush();
    expect(h.events).toContain("delete:file://1.mp3");
    expect(h.events).not.toContain("add:file://1.mp3");
    h.detach.resolve();
    await disposed;
    expect(h.events.indexOf("detached")).toBeLessThan(h.events.indexOf("delete:file://0.mp3"));
    expect(h.failures).toEqual([]);
  });

  it("holds a wrapped 429 for typed milliseconds, probes once, then closes the wave", async () => {
    const h = fixture();
    for (const segment of h.segments("item", "First complete sentence. Second complete sentence."))
      h.accept(segment);
    const error = {
      _tag: "RemoteEnvironmentAuthFetchError",
      cause: new CloudTtsRateLimitError({ retryAfterMillis: 1250 }),
    };
    h.requests[0]!.reject(error);
    await flush();
    expect(h.failures).toEqual([]);
    await vi.advanceTimersByTimeAsync(1249);
    expect(h.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.requests).toHaveLength(2);
    h.requests[1]!.reject(error);
    await flush();
    expect(h.failures[0]?.reason).toBe("rate-limited");
    await vi.advanceTimersByTimeAsync(60000);
    expect(h.requests).toHaveLength(2);
    await h.playback.dispose();
  });

  it("uses the queue's default 10-second hold and its 60-second timeout without spontaneous retries", async () => {
    const h = fixture();
    h.accept(h.segments("item", "A complete answer.")[0]!);
    h.requests[0]!.reject(new CloudTtsRateLimitError({}));
    await flush();
    await vi.advanceTimersByTimeAsync(9999);
    expect(h.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(60000);
    expect(h.failures[0]).toMatchObject({ reason: "failed", detail: "timeout" });
    await vi.advanceTimersByTimeAsync(65000);
    expect(h.requests).toHaveLength(2);
    await h.playback.dispose();
  });

  it("rejects malformed or empty audio before readiness, and reports a native decode failure", async () => {
    const h = fixture();
    h.accept(h.segments("item", "A complete answer.")[0]!);
    h.requests[0]!.resolve(new Uint8Array());
    await flush();
    expect(h.writes).toEqual([]);
    expect(h.failures[0]).toMatchObject({ detail: "audio" });
    await h.playback.dispose();
    const valid = fixture();
    valid.accept(valid.segments("item", "A complete answer.")[0]!);
    valid.requests[0]!.resolve(mp3);
    await flush();
    valid.event({ kind: "state", uri: "file://0.mp3", ended: false, failed: true });
    expect(valid.failures[0]).toMatchObject({ detail: "audio" });
    await valid.playback.dispose();
  });
});

describe("safe typed read-aloud failures", () => {
  it.each([
    [new CloudTtsError({ reason: "rejected-key" }), "rejected-key", 422],
    [new CloudTtsError({ reason: "configuration-changed" }), "configuration", 422],
    [new CloudTtsInputError({}), "input", 400],
    [new CloudTtsUnavailableError({}), "failed", 502],
    [new CloudTtsTimeoutError({}), "timeout", 504],
    [{ _tag: "EnvironmentAuthInvalidError" }, "authorization", 401],
    [{ _tag: "EnvironmentScopeRequiredError" }, "authorization", 403],
  ])(
    "classifies a wrapped typed failure without including response text",
    (cause, detail, status) => {
      const failure = readAloudFailure({
        _tag: "RemoteEnvironmentAuthFetchError",
        cause,
        message: "SECRET RESPONSE TEXT",
      });
      expect(failure).toMatchObject({ detail, status });
      expect(failure.message).not.toContain("SECRET");
    },
  );
  it("does not infer quota from an unproven status or error message", () => {
    expect(readAloudFailure({ status: 402, message: "quota_exceeded" }).reason).toBe("failed");
    expect(() => validateReadAloudMp3(new TextEncoder().encode("not MP3"))).toThrow();
    expect(() => validateReadAloudMp3(mp3.slice(0, -1))).toThrow();
    expect(() => validateReadAloudMp3(mp3)).not.toThrow();
    const tagged = new Uint8Array(mp3.length + 10);
    tagged.set([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]);
    tagged.set(mp3, 10);
    expect(() => validateReadAloudMp3(tagged)).not.toThrow();
  });
});
