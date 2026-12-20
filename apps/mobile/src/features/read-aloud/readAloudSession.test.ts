import {
  CloudTtsError,
  CloudTtsTimeoutError,
  CloudTtsUnavailableError,
  CommandId,
  EnvironmentId,
  MessageId,
  ProviderInstanceId,
  ProviderDriverKind,
  RunId,
  ThreadId,
  TurnItemId,
  type CloudTtsConfiguration,
  type OrchestrationV2Run,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { ThreadApplicationFact } from "@t3tools/client-runtime/state/threads";
import * as DateTime from "effect/DateTime";
import { beforeEach, afterEach, describe, expect, it, vi } from "vite-plus/test";
import { makeThreadApplicationPublisher } from "../../../../../packages/client-runtime/src/state/threadApplications";
import { createReadAloudSession } from "./readAloudSession";
import type { ReadAloudDiagnostic } from "./readAloudDiagnostic";
import type { ReadAloudAccess } from "./readAloudController";
import type { ReadAloudNativeEvent } from "./readAloudPlayback";
const now = DateTime.makeUnsafe("2026-01-01T00:00:00Z");
const provider = ProviderInstanceId.make("codex");
const labels = { codeBlock: "Code", codeBlockWithLang: () => "Code", image: "Image", link: "Link" };
function ref(environment = "one"): ScopedThreadRef {
  return { environmentId: EnvironmentId.make(environment), threadId: ThreadId.make("thread") };
}
function run(
  thread: ScopedThreadRef,
  kind: NonNullable<OrchestrationV2Run["dispatchProvenance"]>["kind"] | undefined = "fresh",
): OrchestrationV2Run {
  return {
    id: RunId.make("run"),
    threadId: thread.threadId,
    ordinal: 1,
    providerInstanceId: provider,
    modelSelection: { instanceId: provider, model: "test" },
    providerThreadId: null,
    userMessageId: MessageId.make("user"),
    rootNodeId: null,
    activeAttemptId: null,
    status: "running",
    requestedAt: now,
    startedAt: now,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
    ...(kind === undefined
      ? {}
      : {
          dispatchProvenance: {
            kind,
            commandId: CommandId.make("command"),
            messageId: MessageId.make("user"),
          },
        }),
  };
}
type ItemOptions = {
  text?: string;
  phase?: "partial_answer" | "final_answer" | "commentary" | undefined;
  streaming?: boolean;
  delivery?: "async";
  visibility?: "local" | "inherited" | "synthetic";
  sourceThreadId?: ThreadId;
};
function item(thread: ScopedThreadRef, options: ItemOptions = {}): ThreadApplicationFact {
  const text = options.text ?? "A complete answer that is long enough.";
  return {
    type: "turn-item.updated",
    text,
    row: {
      position: 0,
      visibility: options.visibility ?? "local",
      sourceThreadId: options.sourceThreadId ?? thread.threadId,
      sourceItemId: TurnItemId.make("item"),
      item: {
        type: "assistant_message",
        id: TurnItemId.make("item"),
        threadId: thread.threadId,
        runId: RunId.make("run"),
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: options.streaming === true ? "running" : "completed",
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        messageId: MessageId.make("answer"),
        text,
        streaming: options.streaming ?? false,
        ...(Object.hasOwn(options, "phase") ? { phase: options.phase } : { phase: "final_answer" }),
        ...(options.delivery === undefined ? {} : { delivery: options.delivery }),
      },
    },
  };
}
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
const mp3 = new Uint8Array(
  Buffer.from(
    "//uQxAADwAABpAAAACAAADSAAAAETEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//uSxDkDwAABpAAAACAAADSAAAAEVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/7ksQ5A8AAAaQAAAAgAAA0gAAABFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVU=",
    "base64",
  ),
);
function fixture(
  options: {
    configuration?: boolean;
    activation?: boolean;
    changed?: () => void;
    diagnostic?: ReadAloudDiagnostic;
    streamingSynthesis?: boolean;
    environment?: string;
  } = {},
) {
  const thread = ref(options.environment);
  const publisher = makeThreadApplicationPublisher(thread, 0);
  publisher.progress(0, true, true);
  const marker = deferred<{ ref: ScopedThreadRef; snapshotSequence: number }>();
  const configuration = deferred<CloudTtsConfiguration>();
  const activation = deferred<boolean>();
  const synth = deferred<Uint8Array>();
  const tail = deferred<void>();
  const events: string[] = [];
  const checks = { access: 0, owns: 0, configurationIdentity: 0 };
  const signals: AbortSignal[] = [];
  const listeners = new Set<() => void>();
  let owner = true;
  let settingsIdentity = "initial";
  let preempt: (() => void) | undefined;
  let nativeListener: ((event: ReadAloudNativeEvent) => void) | undefined;
  let nativeRequested = false;
  let access: ReadAloudAccess = {
    kind: "ready",
    permitted: true,
    configured: true,
    runDispatchProvenance: true,
    drivers: new Map([[provider, ProviderDriverKind.make("codex")]]),
    environment: {
      environmentId: thread.environmentId,
      label: "test",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "test",
      capabilities: {
        repositoryIdentity: false,
        cloudVoiceSynthesis: true,
        ...(options.streamingSynthesis ? { cloudVoiceSynthesisStream: true } : {}),
      },
    },
  };
  const session = createReadAloudSession({
    ref: thread,
    diagnostic: options.diagnostic,
    sessionId: "integration",
    locale: "en",
    labels,
    access: () => {
      checks.access++;
      return access;
    },
    watchAccess: (_ref, listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    mountThread: () => {
      events.push("mount");
      return () => {
        events.push("unmount");
      };
    },
    requestBoundary: (_ref, signal) => {
      signals.push(signal);
      events.push("marker");
      return marker.promise;
    },
    configurationIdentity: () => {
      checks.configurationIdentity++;
      return settingsIdentity;
    },
    configuration: async (signal, canSend) => {
      signals.push(signal);
      if (!canSend()) throw new Error("Unpermitted request");
      events.push("configuration");
      return options.configuration
        ? configuration.promise
        : { provider: "elevenlabs", configured: true, voiceId: "test" };
    },
    acquire(cancel) {
      events.push("acquire");
      preempt = cancel;
      return {
        owns: () => {
          checks.owns++;
          return owner;
        },
        activate: async () => {
          events.push("activate");
          return options.activation ? activation.promise : true;
        },
        release: async () => {
          events.push("release");
        },
      };
    },
    native: () => {
      events.push("native");
      return {
        add: () => {
          events.push("add");
        },
        select: () => {
          events.push("select");
        },
        remove: async () => {},
        requestPlay: (requested) => {
          nativeRequested = requested;
          events.push(requested ? "play" : "pause");
        },
        continueRequested: () => {
          events.push(nativeRequested ? "play" : "pause");
        },
        listen: (listener) => {
          nativeListener = listener;
          return () => {
            events.push("unlisten");
            nativeListener = undefined;
          };
        },
        detach: async () => {
          events.push("detach");
        },
      };
    },
    synthesize: async (_text, signal, canSend) => {
      signals.push(signal);
      if (!canSend()) throw new Error("Unpermitted request");
      events.push("synthesize");
      return synth.promise;
    },
    ...(options.streamingSynthesis
      ? {
          stream: async (
            selected: CloudTtsConfiguration,
            _text: string,
            signal: AbortSignal,
            allowed: () => boolean,
            append: (bytes: Uint8Array) => Promise<void>,
          ) => {
            signals.push(signal);
            expect(selected.voiceId).toBe("test");
            expect(allowed()).toBe(true);
            events.push("stream-post");
            await append(mp3.slice(0, 417));
            await tail.promise;
            if (allowed()) await append(mp3.slice(417));
          },
          openStream: async () => ({
            uri: "t3-read-aloud://audio/session.mp3",
            async append() {
              events.push("stream-append");
            },
            async finish() {
              events.push("stream-finish");
            },
            remove() {
              events.push("stream-remove");
            },
          }),
        }
      : {}),
    write: async () => {
      events.push("write");
      return {
        uri: "file://audio.mp3",
        remove: () => {
          events.push("delete");
        },
      };
    },
    now: Date.now,
    schedule(callback, delay) {
      const timer = setTimeout(callback, delay);
      return () => clearTimeout(timer);
    },
    changed: () => options.changed?.(),
  });
  return {
    session,
    checks,
    watchers: () => listeners.size,
    thread,
    events,
    marker,
    signals,
    configuration,
    activation,
    synth,
    tail,
    native: (event: ReadAloudNativeEvent) => {
      if (event.kind === "intent") nativeRequested = event.requested;
      nativeListener?.(event);
    },
    changeConfiguration() {
      settingsIdentity = "changed";
      for (const listener of listeners) listener();
    },
    revoke() {
      owner = false;
      preempt?.();
    },
    access(next: ReadAloudAccess) {
      access = next;
      for (const listener of listeners) listener();
    },
    ready() {
      if (access.kind !== "ready") throw new Error("not ready");
      return access;
    },
    apply(source: "live" | "http-snapshot", sequence: number, facts: ThreadApplicationFact[]) {
      publisher.applied(source, sequence, facts);
      publisher.progress(sequence, true, true);
    },
    async begin() {
      session.toggle();
      await flush();
      marker.resolve({ ref: thread, snapshotSequence: 10 });
      await flush();
      publisher.progress(10, true, true);
    },
    close() {
      session.dispose();
      publisher.close();
    },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("read-aloud session causal path", () => {
  it("uses one configuration read when arming and revokes an already playing stream", async () => {
    const h = fixture({ streamingSynthesis: true });
    try {
      await h.begin();
      h.apply("live", 12, [runFact(h.thread), item(h.thread)]);
      await flush();
      expect(h.events.filter((event) => event === "configuration")).toHaveLength(1);
      expect(h.events.filter((event) => event === "stream-post")).toHaveLength(1);
      expect(h.events).toContain("add");
      expect(h.events).not.toContain("stream-finish");
      h.changeConfiguration();
      h.tail.resolve();
      await flush();
      expect(h.signals.at(-1)?.aborted).toBe(true);
      expect(h.events.filter((event) => event === "stream-append")).toHaveLength(1);
      expect(h.events).toContain("stream-remove");
      expect(h.session.getSnapshot().failure).toBe("configuration");
    } finally {
      h.close();
    }
  });

  it("keeps calls, outputs and cancellation identical with bounded diagnostics and a throwing writer", async () => {
    for (const route of ["fresh", "snapshot-first", "startup-cancel", "reentrant-exit"] as const) {
      const results: unknown[] = [];
      for (const mode of ["off", "on", "throw"] as const) {
        vi.resetModules();
        const { createReadAloudDiagnostic } = await import("./readAloudDiagnostic");
        const lines: string[] = [];
        let exited = false;
        const h = fixture({
          configuration: route === "startup-cancel",
          diagnostic: createReadAloudDiagnostic(mode === "off" ? "0" : "1", (line) => {
            lines.push(line);
            if (mode === "throw") throw new Error("PRIVATE_WRITER_FAILURE");
          }),
          changed() {
            if (
              route === "reentrant-exit" &&
              !exited &&
              h.session.getSnapshot().playback !== null
            ) {
              exited = true;
              h.session.dispose();
            }
          },
        });
        try {
          if (route === "startup-cancel") {
            h.session.toggle();
            await flush();
            h.close();
            h.configuration.resolve({ provider: "elevenlabs", configured: true, voiceId: "test" });
          } else {
            await h.begin();
            if (route === "snapshot-first")
              h.apply("http-snapshot", 11, [runFact(h.thread), item(h.thread)]);
            h.apply("live", 12, [
              runFact(h.thread),
              item(h.thread, { text: "תשובה בעברית לבדיקה." }),
            ]);
          }
          await flush();
          expect(h.events.filter((event) => event === "synthesize")).toHaveLength(
            route === "fresh" ? 1 : 0,
          );
          h.revoke();
          h.synth.resolve(mp3);
          await flush();
          h.close();
          await flush();
          results.push({
            events: h.events,
            checks: h.checks,
            aborted: h.signals.map((signal) => signal.aborted),
            watchers: h.watchers(),
            state: h.session.getSnapshot(),
          });
          if (mode === "on") {
            expect(lines.filter((line) => line.includes('"capture-start"'))).toHaveLength(1);
            expect(lines.filter((line) => line.includes('"end"'))).toHaveLength(1);
            if (route === "startup-cancel") {
              expect(lines.at(-1)).toContain('"reason":"startup-failed"');
              expect(lines.some((line) => line.includes('"event":"generation"'))).toBe(false);
            }
            expect(lines.some((line) => line.includes('"synthesize-entered"'))).toBe(
              route === "fresh",
            );
            if (route === "fresh") {
              const records = lines.map((line) => JSON.parse(line.slice("RA_DIAG ".length)));
              expect(records).toContainEqual(
                expect.objectContaining({ event: "boundary", result: "success", boundary: 10 }),
              );
              expect(records).toContainEqual(
                expect.objectContaining({
                  event: "progress",
                  synchronized: true,
                  available: true,
                  cursor: 10,
                }),
              );
              expect(records).toContainEqual(
                expect.objectContaining({
                  event: "run",
                  factType: "run.created",
                  source: "live",
                  createdSequence: 12,
                  provenanceKind: "fresh",
                }),
              );
              expect(records).toContainEqual(
                expect.objectContaining({
                  event: "item",
                  firstSeen: true,
                  local: true,
                  source: "live",
                  phase: "final_answer",
                  streaming: false,
                }),
              );
              for (const event of [
                "segment-output",
                "playback-accepted",
                "queue-run",
                "synthesize-entered",
              ]) {
                expect(records.filter((record) => record.event === event)).toHaveLength(1);
              }
            }
          }
          if (mode === "off") expect(lines).toHaveLength(0);
          expect(lines.join("")).not.toContain("תשובה");
          expect(lines.join("")).not.toContain("PRIVATE_WRITER_FAILURE");
        } finally {
          h.close();
        }
      }
      expect(results[1]).toEqual(results[0]);
      expect(results[2]).toEqual(results[0]);
    }
  });

  it.each([false, true])(
    "captures only the first public activation after a failed publish: %s",
    async (failedPublish) => {
      vi.resetModules();
      const { createReadAloudDiagnostic } = await import("./readAloudDiagnostic");
      const lines: string[] = [];
      const diagnostic = createReadAloudDiagnostic("1", (line) => lines.push(line))!;
      const failure = new Error("starting publication failed");
      let rejectStarting = failedPublish;
      const first = fixture({
        diagnostic,
        changed() {
          if (rejectStarting) throw failure;
        },
      });
      expect(lines).toHaveLength(0);
      if (failedPublish) {
        let thrown: unknown;
        try {
          first.session.toggle();
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBe(failure);
        expect(first.session.getSnapshot().controller.kind).toBe("starting");
        expect(first.checks.access).toBe(0);
        expect(first.events).toEqual([]);
        expect(lines.at(-1)).toContain('"reason":"startup-failed"');
        expect(vi.getTimerCount()).toBe(0);
        rejectStarting = false;
      } else await first.begin();
      first.session.toggle();
      await first.begin();
      first.close();
      const count = lines.length;
      const remount = fixture({
        diagnostic: createReadAloudDiagnostic("1", (line) => lines.push(line)),
      });
      await remount.begin();
      remount.close();
      const other = fixture({ diagnostic, environment: "second" });
      await other.begin();
      other.close();
      expect(diagnostic.begin(ref("third"))).toBeUndefined();
      expect(lines).toHaveLength(count);
      expect(lines.filter((line) => line.includes('"capture-start"'))).toHaveLength(1);
      expect(lines.filter((line) => line.includes('"event":"generation"'))).toHaveLength(
        failedPublish ? 0 : 1,
      );
    },
  );

  it("preserves a new activation opened while rejecting the previous initial access", async () => {
    let restarted = false;
    const h = fixture({
      changed() {
        if (restarted || h.session.getSnapshot().controller.kind !== "off") return;
        restarted = true;
        h.access({ ...h.ready(), runDispatchProvenance: true });
        h.session.toggle();
      },
    });
    try {
      h.access({ ...h.ready(), runDispatchProvenance: false });
      h.session.toggle();
      await flush();
      h.marker.resolve({ ref: h.thread, snapshotSequence: 10 });
      await flush();
      h.apply("live", 10, []);
      expect(h.session.getSnapshot().controller.kind).toBe("active");
      expect(h.watchers()).toBeGreaterThan(0);
    } finally {
      h.close();
    }
  });

  it("keeps a replacement session alive when an unavailable callback restarts it", async () => {
    let restarted = false;
    const h = fixture({
      changed() {
        if (restarted || h.session.getSnapshot().controller.kind !== "unavailable") return;
        restarted = true;
        h.access({ ...h.ready(), runDispatchProvenance: true });
        h.session.toggle();
        h.session.toggle();
      },
    });
    try {
      await h.begin();
      h.access({ ...h.ready(), runDispatchProvenance: false });
      await flush();
      expect(h.session.getSnapshot().controller.kind).toBe("active");
      expect(h.watchers()).toBeGreaterThan(0);
    } finally {
      h.close();
    }
  });

  it("disposes playback created during reentrant exit before retaining it", async () => {
    let exited = false;
    const h = fixture({
      changed() {
        if (!exited && h.session.getSnapshot().playback !== null) {
          exited = true;
          h.session.dispose();
        }
      },
    });
    try {
      h.session.toggle();
      await flush();
      expect(h.session.getSnapshot().controller.kind).toBe("off");
      expect(h.events).toContain("unlisten");
      expect(h.events).toContain("detach");
      expect(h.watchers()).toBe(0);
    } finally {
      h.close();
    }
  });

  it("keeps history and pending silent, then carries a proven live item through HTTP, write and playlist", async () => {
    const h = fixture();
    h.session.toggle();
    await flush();
    h.apply("http-snapshot", 5, [runFact(h.thread), item(h.thread)]);
    expect(h.events).not.toContain("synthesize");
    h.marker.resolve({ ref: h.thread, snapshotSequence: 10 });
    await flush();
    h.apply("live", 11, [runFact(h.thread), item(h.thread)]);
    expect(h.events).not.toContain("synthesize");
    h.close();
    const fresh = fixture();
    await fresh.begin();
    fresh.apply("live", 11, [runFact(fresh.thread), item(fresh.thread)]);
    await flush();
    expect(fresh.events).toContain("synthesize");
    fresh.synth.resolve(mp3);
    await flush();
    expect(fresh.events.slice(-4)).toEqual(["write", "add", "select", "play"]);
    fresh.close();
    await flush();
    expect(fresh.signals.slice(0, 2).every((signal) => signal.aborted)).toBe(true);
    expect(fresh.events.indexOf("detach")).toBeLessThan(fresh.events.indexOf("delete"));
  });

  it.each(["configuration", "activation", "marker", "synthesis"] as const)(
    "cannot revive a disposed route after late %s",
    async (stage) => {
      const h = fixture({
        configuration: stage === "configuration",
        activation: stage === "activation",
      });
      h.session.toggle();
      await flush();
      if (stage === "synthesis") {
        h.marker.resolve({ ref: h.thread, snapshotSequence: 10 });
        await flush();
        h.apply("live", 11, [runFact(h.thread), item(h.thread)]);
        await flush();
      }
      h.close();
      h.configuration.resolve({ provider: "elevenlabs", voiceId: "test", configured: true });
      h.activation.resolve(true);
      h.marker.resolve({ ref: h.thread, snapshotSequence: 10 });
      h.synth.resolve(mp3);
      await flush();
      expect(h.session.getSnapshot().controller.kind).toBe("off");
      expect(h.events).not.toContain("write");
      expect(h.events).not.toContain("add");
      if (stage === "configuration" || stage === "activation")
        expect(h.events).not.toContain("marker");
    },
  );

  it("keeps the active boundary and Pause across two push-to-talk recordings", async () => {
    const h = fixture();
    await h.begin();
    h.session.pause();
    for (let index = 0; index < 2; index++) {
      expect(await h.session.suspendForRecording()).toBe(true);
      expect(h.session.getSnapshot().controller.kind).toBe("active");
      await h.session.resumeAfterRecording();
    }
    h.apply("live", 11, [runFact(h.thread), item(h.thread)]);
    await flush();
    h.synth.resolve(mp3);
    await flush();
    expect(h.session.getSnapshot().playback?.requested).toBe(false);
    expect(h.events.filter((event) => event === "acquire")).toHaveLength(3);
    expect(h.events.filter((event) => event === "marker")).toHaveLength(1);
    expect(h.events.slice(-4)).toEqual(["write", "add", "select", "pause"]);
    h.close();
  });

  it("ignores a late completion and new items from a stopped reply", async () => {
    const h = fixture();
    await h.begin();
    h.apply("live", 11, [runFact(h.thread), item(h.thread)]);
    await flush();
    h.session.stopCurrent();
    h.synth.resolve(mp3);
    await flush();
    const later = item(h.thread);
    if (later.type !== "turn-item.updated") throw new Error("Expected an item");
    if (later.row.item.type !== "assistant_message")
      throw new Error("Expected an assistant message");
    const id = TurnItemId.make("later-item");
    h.apply("live", 12, [
      {
        ...later,
        row: { ...later.row, sourceItemId: id, item: { ...later.row.item, id } },
      },
    ]);
    await flush();
    expect(h.events).not.toContain("write");
    expect(h.events.filter((event) => event === "synthesize")).toHaveLength(1);
    expect(h.session.getSnapshot().controller.kind).toBe("active");
    h.close();
  });

  it("recording preemption aborts the generation without old cleanup changing the new owner", async () => {
    const h = fixture();
    await h.begin();
    h.apply("live", 11, [runFact(h.thread), item(h.thread)]);
    await flush();
    const plays = h.events.filter((event) => event === "play").length;
    h.revoke();
    h.synth.resolve(mp3);
    await flush();
    expect(h.session.getSnapshot().failure).toBe("recording");
    expect(h.events).not.toContain("write");
    expect(h.events.filter((event) => event === "play")).toHaveLength(plays);
    expect(h.events).toContain("detach");
    expect(h.signals.every((signal) => signal.aborted)).toBe(true);
    h.close();
  });

  it.each(["configuration", "synthesis"] as const)(
    "keeps the generation and Pause while session revalidation holds %s",
    async (stage) => {
      const h = fixture();
      await h.begin();
      const ready = h.ready();
      const generation = h.session.getSnapshot().controller;
      h.apply("live", 11, [runFact(h.thread), item(h.thread)]);
      if (stage === "synthesis") await flush();
      h.access({ kind: "reconnecting" });
      h.session.pause();
      if (stage === "synthesis") h.synth.resolve(mp3);
      await flush();
      expect(h.session.getSnapshot().failure).toBeNull();
      expect(h.events).not.toContain("write");
      if (stage === "configuration") expect(h.events).not.toContain("synthesize");
      h.access(ready);
      await flush();
      if (stage === "configuration") {
        h.synth.resolve(mp3);
        await flush();
      }
      expect(h.session.getSnapshot().controller).toEqual(generation);
      expect(h.events.filter((event) => event === "synthesize")).toHaveLength(1);
      expect(h.events.slice(-4)).toEqual(["write", "add", "select", "pause"]);
      h.close();
      await flush();
      expect(h.watchers()).toBe(0);
    },
  );

  it("cancels a held authorization check on route exit without publishing audio", async () => {
    const h = fixture();
    await h.begin();
    h.apply("live", 11, [runFact(h.thread), item(h.thread)]);
    await flush();
    const ready = h.ready();
    h.access({ kind: "reconnecting" });
    h.synth.resolve(mp3);
    await flush();
    h.close();
    h.access(ready);
    await flush();
    expect(h.events).not.toContain("write");
    expect(h.watchers()).toBe(0);
  });

  it.each([
    [{ _tag: "EnvironmentAuthInvalidError" }, "authorization"],
    [{ _tag: "EnvironmentScopeRequiredError" }, "authorization"],
    [new CloudTtsError({ reason: "rejected-key" }), "rejected-key"],
    [new CloudTtsError({ reason: "missing-configuration" }), "configuration"],
    [new CloudTtsUnavailableError({}), "failed"],
    [new CloudTtsTimeoutError({}), "timeout"],
  ] as const)("stops the live generation on terminal HTTP failure %s", async (cause, reason) => {
    const h = fixture();
    await h.begin();
    h.apply("live", 11, [runFact(h.thread), item(h.thread)]);
    await flush();
    h.synth.reject({ _tag: "RemoteEnvironmentAuthFetchError", cause, message: "PRIVATE RESPONSE" });
    await flush();
    expect(h.session.getSnapshot().failure).toBe(reason);
    expect(h.session.getSnapshot().controller.kind).toBe("off");
    expect(h.events).not.toContain("write");
    expect(h.events).toContain("detach");
    expect(h.events).toContain("unmount");
    await vi.advanceTimersByTimeAsync(65000);
    expect(h.events.filter((event) => event === "synthesize")).toHaveLength(1);
    h.close();
  });

  it("rejects a configuration change while arming and cancels synthesis after scope loss", async () => {
    const pending = fixture({ configuration: true });
    pending.session.toggle();
    await flush();
    pending.changeConfiguration();
    pending.configuration.resolve({ provider: "elevenlabs", voiceId: "test", configured: true });
    await flush();
    expect(pending.session.getSnapshot().failure).toBe("configuration");
    expect(pending.events).not.toContain("marker");
    pending.close();
    const active = fixture();
    await active.begin();
    active.apply("live", 11, [runFact(active.thread), item(active.thread)]);
    await flush();
    active.access({ ...active.ready(), permitted: false });
    active.synth.resolve(mp3);
    await flush();
    expect(active.session.getSnapshot().failure).toBe("authorization");
    expect(active.events).not.toContain("write");
    active.close();
  });

  it.each(["scope", "capability", "configuration"] as const)(
    "exposes unavailable %s and performs no marker or synthesis",
    async (reason) => {
      const h = fixture();
      const ready = h.ready();
      h.access(
        reason === "scope"
          ? { ...ready, permitted: false }
          : reason === "configuration"
            ? { ...ready, configured: false }
            : { ...ready, runDispatchProvenance: undefined },
      );
      h.session.toggle();
      await flush();
      expect(h.session.getSnapshot().controller).toMatchObject({ kind: "unavailable", reason });
      expect(h.events).not.toContain("marker");
      expect(h.events).not.toContain("synthesize");
      expect(h.events).not.toContain("acquire");
      h.close();
    },
  );
});
function runFact(thread: ScopedThreadRef): ThreadApplicationFact {
  return { type: "run.created", run: run(thread) };
}
