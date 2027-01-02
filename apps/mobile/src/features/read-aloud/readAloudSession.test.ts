import {
  CloudTtsError,
  CloudTtsTimeoutError,
  CloudTtsUnavailableError,
} from "@t3tools/contracts/cloudTts";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { CloudTtsConfiguration } from "@t3tools/contracts/cloudTts";
import type {
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadStreamItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  EnvironmentThreads,
  onThreadApplication,
  ThreadSnapshotLoader,
  type ThreadApplicationFact,
} from "@t3tools/client-runtime/state/threads";
import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../../../../../packages/client-runtime/src/connection/model";
import { EnvironmentSupervisor } from "../../../../../packages/client-runtime/src/connection/supervisor";
import { EnvironmentCacheStore } from "../../../../../packages/client-runtime/src/platform/persistence";
import type { WsRpcProtocolClient } from "../../../../../packages/client-runtime/src/rpc/protocol";
import type { RpcSession } from "../../../../../packages/client-runtime/src/rpc/session";
import {
  v2Projection,
  v2ThreadId,
} from "../../../../../packages/client-runtime/src/state/orchestrationV2TestFixtures";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { describe, expect, it } from "@effect/vitest";
import { beforeEach, afterEach, vi } from "vite-plus/test";
import { makeThreadApplicationPublisher } from "../../../../../packages/client-runtime/src/state/threadApplications";
import { createReadAloudSession } from "./readAloudSession";
import type { ReadAloudDiagnostic } from "./readAloudDiagnostic";
import type { ReadAloudAccess } from "./readAloudController";
import type { ReadAloudNativeEvent } from "./readAloudPlayback";
import { validateReadAloudWav } from "./voiceCatalogWav";

type SessionVoice = Awaited<
  ReturnType<Parameters<typeof createReadAloudSession>[0]["configuration"]>
>;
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
  id?: string;
  runId?: RunId;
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
      sourceItemId: TurnItemId.make(options.id ?? "item"),
      item: {
        type: "assistant_message",
        id: TurnItemId.make(options.id ?? "item"),
        threadId: thread.threadId,
        runId: options.runId ?? RunId.make("run"),
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: options.streaming === true ? "running" : "completed",
        title: null,
        startedAt: now,
        completedAt: options.streaming ? null : now,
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
    gemini?: boolean;
    environment?: string;
    clientThread?: ScopedThreadRef;
    testPlayer?: boolean;
    synthesize?: (text: string) => Promise<Uint8Array>;
  } = {},
) {
  const thread = options.clientThread ?? ref(options.environment);
  const publisher = options.clientThread ? undefined : makeThreadApplicationPublisher(thread, 0);
  publisher?.progress(0, true, true);
  const marker = deferred<{ ref: ScopedThreadRef; snapshotSequence: number }>();
  const configuration = deferred<CloudTtsConfiguration>();
  const activation = deferred<boolean>();
  const synth = deferred<Uint8Array>();
  const tail = deferred<void>();
  const events: string[] = [];
  const streamTexts: string[] = [];
  const checks = { access: 0, owns: 0, configurationIdentity: 0 };
  const signals: AbortSignal[] = [];
  const listeners = new Set<() => void>();
  let owner = true;
  let settingsIdentity = "initial";
  let preempt: (() => void) | undefined;
  let nativeListener: ((event: ReadAloudNativeEvent) => void) | undefined;
  let nativeRequested = false;
  let nativeRevision = 0;
  let selected = -1;
  let playing = false;
  const playlist: string[] = [];
  const played: string[] = [];
  let files = 0;
  const beginPlayback = (automatic = false) => {
    const uri = playlist[selected];
    if (!options.testPlayer || !nativeRequested || playing || !uri) return;
    playing = true;
    played.push(uri);
    nativeListener?.({
      kind: "state",
      revision: nativeRevision,
      uri,
      ended: false,
      failed: false,
      automatic,
      playing: true,
    });
  };
  let access: ReadAloudAccess = {
    kind: "ready",
    permitted: true,
    configured: true,
    runDispatchProvenance: true,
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
      if (options.configuration) return configuration.promise;
      return options.gemini
        ? { provider: "gemini", configured: true, voiceId: "Kore", streaming: false }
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
        add: (uri) => {
          playlist.push(uri);
          events.push("add");
        },
        select: (index) => {
          selected = index;
          playing = false;
          events.push("select");
        },
        remove: async (index) => {
          playlist.splice(index, 1);
          if (selected === index) playing = false;
          if (selected >= index) selected--;
        },
        arm(requested, revision) {
          nativeRequested = requested;
          nativeRevision = revision;
        },
        requestPlay: (requested, revision) => {
          nativeRevision = revision;
          nativeRequested = requested;
          events.push(requested ? "play" : "pause");
          if (requested) beginPlayback();
        },
        continueRequested: () => {
          events.push(nativeRequested ? "play" : "pause");
          beginPlayback();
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
    synthesize: async (text, signal, canSend) => {
      signals.push(signal);
      if (!canSend()) throw new Error("Unpermitted request");
      events.push("synthesize");
      return options.synthesize?.(text) ?? synth.promise;
    },
    ...(options.streamingSynthesis
      ? {
          stream: async (
            selected: SessionVoice,
            text: string,
            signal: AbortSignal,
            allowed: () => boolean,
            append: (bytes: Uint8Array) => Promise<void>,
          ) => {
            signals.push(signal);
            expect(selected.voiceId).toBe("test");
            expect(allowed()).toBe(true);
            events.push("stream-post");
            streamTexts.push(text);
            await append(mp3.slice(0, 417));
            await tail.promise;
            if (allowed()) await append(mp3.slice(417));
          },
          openStream: async () => ({
            uri: options.testPlayer
              ? `t3-read-aloud://audio/${files++}.mp3`
              : "t3-read-aloud://audio/session.mp3",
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
    ...(options.gemini ? { validateAudio: validateReadAloudWav } : {}),
    write: async () => {
      events.push(options.gemini ? "write-wav" : "write");
      return {
        uri: options.testPlayer ? `file://${files++}.mp3` : "file://audio.mp3",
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
    played,
    finishPlayback() {
      const uri = playlist[selected];
      if (!nativeRequested || !playing || !uri) throw new Error("No running player");
      playing = false;
      if (playlist[selected + 1]) {
        selected++;
        beginPlayback(true);
      } else {
        nativeListener?.({
          kind: "state",
          revision: nativeRevision,
          uri,
          ended: true,
          failed: false,
        });
      }
    },
    checks,
    watchers: () => listeners.size,
    thread,
    events,
    streamTexts,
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
      publisher?.applied(source, sequence, facts);
      publisher?.progress(sequence, true, true);
    },
    async begin(held = false) {
      session.toggle(held);
      await flush();
      marker.resolve({ ref: thread, snapshotSequence: 10 });
      await flush();
      publisher?.progress(10, true, true);
    },
    close() {
      session.dispose();
      publisher?.close();
    },
  };
}

const clientThreadStream = Effect.fnUntraced(function* (
  thread: ScopedThreadRef,
  cached: OrchestrationV2ThreadProjection,
) {
  const inputs = yield* Queue.unbounded<OrchestrationV2ThreadStreamItem>();
  const target = new PrimaryConnectionTarget({
    environmentId: thread.environmentId,
    label: "Test environment",
    httpBaseUrl: "https://environment.example.test",
    wsBaseUrl: "wss://environment.example.test",
  });
  const requestedSnapshot = deferred<void>();
  const client = {
    [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: (input: { afterSequence?: number }) => {
      if (input.afterSequence === undefined) requestedSnapshot.resolve(undefined);
      return Stream.fromQueue(inputs);
    },
  } as unknown as WsRpcProtocolClient;
  const session = {
    client,
    initialConfig: Effect.succeed({} as never),
    subscribeServerConfig: () => Stream.empty,
    socketOpened: Effect.void,
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    closed: Effect.never,
  } satisfies RpcSession;
  const supervisor = EnvironmentSupervisor.of({
    target,
    state: yield* SubscriptionRef.make<SupervisorConnectionState>({
      ...AVAILABLE_CONNECTION_STATE,
      desired: true,
      network: "online",
      phase: "connected",
    }),
    session: yield* SubscriptionRef.make<Option.Option<RpcSession>>(Option.some(session)),
    prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  });
  const cache = EnvironmentCacheStore.of({
    loadShell: () => Effect.succeedNone,
    saveShell: () => Effect.void,
    loadThread: () => Effect.succeedSome({ snapshotSequence: 10, projection: cached }),
    saveThread: () => Effect.void,
    saveThreadIfNewer: () => Effect.succeed(true),
    removeThread: () => Effect.void,
    loadServerConfig: () => Effect.succeedNone,
    saveServerConfig: () => Effect.void,
    loadVcsRefs: () => Effect.succeedNone,
    saveVcsRefs: () => Effect.void,
    removeVcsRefs: () => Effect.void,
    clearVcsRefs: () => Effect.void,
    clear: () => Effect.void,
  });
  const state = yield* EnvironmentThreads.makeEnvironmentThreadState(thread.threadId).pipe(
    Effect.provideService(EnvironmentSupervisor, supervisor),
    Effect.provideService(EnvironmentCacheStore, cache),
    Effect.provideService(ThreadSnapshotLoader, {
      load: () => Effect.die("Unexpected HTTP snapshot load"),
    }),
  );
  return {
    projection: () => Option.getOrThrow(SubscriptionRef.getUnsafe(state).data),
    async mismatch(delta: OrchestrationV2ThreadStreamItem) {
      Queue.offerUnsafe(inputs, delta);
      await requestedSnapshot.promise;
    },
    async send(cursor: number, ...events: OrchestrationV2ThreadStreamItem[]) {
      const applied = deferred<void>();
      const stop = onThreadApplication(thread, (application) => {
        if (
          application.kind === "progress" &&
          application.synchronized &&
          application.cursor === cursor
        )
          applied.resolve(undefined);
      });
      try {
        Queue.offerAllUnsafe(inputs, events);
        await applied.promise;
        await flush();
      } finally {
        stop();
      }
    },
  };
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("read-aloud session causal path", () => {
  it("uses buffered WAV on a stream-capable environment and retires it when the voice changes", async () => {
    const test = fixture({ gemini: true, streamingSynthesis: true });
    try {
      await test.begin();
      test.apply("live", 11, [
        { type: "run.created", run: run(test.thread) },
        item(test.thread, { text: "שלום, התשובה מוכנה." }),
      ]);
      await flush();
      test.synth.resolve(
        new Uint8Array(
          Buffer.from(
            "524946462600000057415645666d74201000000001000100c05d000080bb00000200100064617461020000000000",
            "hex",
          ),
        ),
      );
      await flush();
      expect(test.events).toContain("write-wav");
      expect(test.events).toContain("play");
      expect(test.events).not.toContain("stream-post");
      test.changeConfiguration();
      await flush();
      expect(test.events).toContain("delete");
      expect(test.session.getSnapshot().failure).toBe("configuration");
    } finally {
      test.close();
    }
  });

  it.effect.each([
    "mirrored",
    "direct",
    "stopped",
    "codex-unknown-phase",
    "repaired",
    "rewritten",
    "cached-only",
  ] as const)("delivers compact thread updates to Android synthesis in order (%s)", (route) =>
    Effect.gen(function* () {
      vi.useRealTimers();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const thread = { ...ref("compact-stream"), threadId: v2ThreadId };
      const h = yield* Effect.acquireRelease(
        Effect.sync(() => fixture({ clientThread: thread, streamingSynthesis: true })),
        (h) => Effect.sync(() => h.close()),
      );
      const phrase = "Here are several useful words for the first phrase,";
      const head = route === "direct" ? "Here" : phrase + " ";
      const follow = (route === "direct" ? phrase.slice(head.length) + " " : "") + "and the rest";
      const tail = " follows in order.";
      const reply = item(thread, {
        text: head,
        streaming: true,
        phase: route === "codex-unknown-phase" ? undefined : "final_answer",
      });
      if (reply.type !== "turn-item.updated" || reply.row.item.type !== "assistant_message")
        throw new Error("Expected an assistant message");
      const assistant = reply.row.item;
      const event = (
        sequence: number,
        event: Extract<OrchestrationV2ThreadStreamItem, { kind: "event" }>["event"],
      ) => ({ kind: "event", sequence, event }) as const;
      const envelope = {
        id: EventId.make("compact-stream"),
        threadId: thread.threadId,
        occurredAt: now,
      };
      const cachedOnly = route === "cached-only";
      const issuedRun = run(thread);
      const cached = cachedOnly
        ? { ...v2Projection, turnItems: [assistant], visibleTurnItems: [reply.row] }
        : v2Projection;
      const delta =
        route === "direct" || cachedOnly
          ? ({ target: "turn-item", id: assistant.id } as const)
          : ({ target: "message", id: assistant.messageId, mirrorItemId: assistant.id } as const);
      const append = (sequence: number, offset: number, chunk: string, done?: true) =>
        ({
          ...delta,
          kind: "text-delta",
          sequence,
          occurredAt: now,
          offset,
          chunk,
          ...(done ? { done } : {}),
        }) as const;
      const stream = yield* clientThreadStream(thread, cached);
      yield* Effect.promise(async () => {
        await h.begin();
        await stream.send(10, { kind: "synchronized", sequence: 10 });
        await stream.send(
          13,
          event(11, { ...envelope, type: "run.created", payload: issuedRun }),
          event(12, {
            ...envelope,
            type: "message.updated",
            payload: {
              id: assistant.messageId,
              threadId: thread.threadId,
              runId: assistant.runId,
              nodeId: null,
              role: "assistant",
              text: head,
              attachments: [],
              streaming: true,
              createdAt: now,
              updatedAt: now,
              createdBy: "agent",
              creationSource: "provider",
            },
          }),
          cachedOnly
            ? { kind: "unknown-event", sequence: 13, eventType: "future.event" }
            : event(13, { ...envelope, type: "turn-item.updated", payload: assistant }),
        );
        expect(h.streamTexts).toEqual(!cachedOnly && route !== "direct" ? [phrase] : []);
        const continued = append(14, head.length, follow);
        await stream.send(14, continued);
        expect(h.streamTexts).toEqual(cachedOnly ? [] : [phrase]);
        if (route === "stopped") h.session.stopCurrent();
        if (route === "rewritten" || route === "repaired") {
          const repairedText =
            route === "rewritten" ? "A rewritten response." : head + follow + tail;
          const repairedItem = {
            ...assistant,
            text: repairedText,
            status: "completed",
            completedAt: now,
            streaming: false,
          } as const;
          await stream.mismatch(append(15, 0, "Invalid offset."));
          await stream.send(
            16,
            {
              kind: "snapshot",
              snapshotSequence: 16,
              projection: {
                ...v2Projection,
                runs: [issuedRun],
                turnItems: [repairedItem],
                visibleTurnItems: [{ ...reply.row, item: repairedItem }],
              },
            },
            { kind: "synchronized", sequence: 16 },
          );
          h.tail.resolve();
          await flush();
          expect(stream.projection().turnItems).toContainEqual(repairedItem);
          expect(h.streamTexts).toEqual(
            route === "rewritten" ? [phrase] : [phrase, "and the rest" + tail],
          );
          if (route === "rewritten") expect(h.signals.at(-1)?.aborted).toBe(true);
          return;
        }
        h.tail.resolve();
        const finished = append(15, head.length + follow.length, tail);
        const done = append(16, head.length + follow.length + tail.length, "", true);
        await stream.send(17, continued, finished, done, done, {
          kind: "unknown-event",
          sequence: 17,
          eventType: "future.event",
        });
        expect(stream.projection().turnItems).toContainEqual(
          expect.objectContaining({
            id: assistant.id,
            text: phrase + " and the rest" + tail,
            streaming: false,
          }),
        );
        expect(h.streamTexts).toEqual(
          cachedOnly ? [] : route === "stopped" ? [phrase] : [phrase, "and the rest" + tail],
        );
        expect(h.events.filter((entry) => entry === "configuration")).toHaveLength(1);
        if (route === "stopped") expect(h.signals.at(-1)?.aborted).toBe(true);
      });
    }),
  );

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

  it("keeps observing new replies while the legacy one-shot owns audio", async () => {
    const h = fixture({ testPlayer: true });
    try {
      await h.begin(true);
      h.synth.resolve(mp3);
      h.apply("live", 11, [{ type: "run.created", run: run(h.thread) }]);
      h.apply("live", 12, [item(h.thread, { text: "The next reply." })]);
      await flush();
      const last = { ...run(h.thread), id: RunId.make("last"), ordinal: 2 };
      h.apply("live", 13, [{ type: "run.created", run: last }]);
      h.apply("live", 14, [
        item(h.thread, { id: "last", runId: last.id, text: "The last reply." }),
      ]);
      await flush();
      expect(h.events.filter((event) => event === "acquire")).toHaveLength(0);
      expect(h.played).toEqual([]);

      await h.session.resumeAfterRecording();
      await flush();
      expect(h.session.getSnapshot().playback?.currentText).toBe("The next reply.");
      h.finishPlayback();
      await flush();
      expect(h.session.getSnapshot().playback?.currentText).toBe("The last reply.");
      h.finishPlayback();
      await flush();
      expect(h.played).toEqual(["file://0.mp3", "file://1.mp3"]);
      expect(h.events.filter((event) => event === "marker")).toHaveLength(1);
      expect(h.events.filter((event) => event === "acquire")).toHaveLength(1);
    } finally {
      h.close();
      await flush();
    }
  });

  it("plays overlapping streamed replies and later runs in order from the native playlist", async () => {
    const h = fixture({ testPlayer: true });
    const first = "The first sentence is ready to read.";
    const tail = "The first reply closes here.";
    try {
      await h.begin();
      h.synth.resolve(mp3);
      h.apply("live", 11, [{ type: "run.created", run: run(h.thread) }]);
      h.apply("live", 12, [item(h.thread, { text: first + " ", streaming: true })]);
      await flush();
      expect(h.played).toEqual(["file://0.mp3"]);

      const next = { ...run(h.thread), id: RunId.make("second"), ordinal: 2 };
      h.apply("live", 13, [{ type: "run.created", run: next }]);
      h.apply("live", 14, [
        item(h.thread, { id: "second", runId: next.id, text: "The second reply." }),
      ]);
      await flush();
      h.apply("live", 15, [item(h.thread, { text: first + " " + tail })]);
      const last = { ...run(h.thread), id: RunId.make("third"), ordinal: 3 };
      h.apply("live", 16, [{ type: "run.created", run: last }]);
      h.apply("live", 17, [
        item(h.thread, { id: "third", runId: last.id, text: "The third reply." }),
      ]);
      await flush();
      expect(h.played).toEqual(["file://0.mp3"]);
      h.session.pause();
      await flush();
      expect(h.played).toEqual(["file://0.mp3"]);
      h.session.play();

      const expected = [first, tail, "The second reply.", "The third reply."];
      for (let index = 0; index < expected.length; index++) {
        expect(h.session.getSnapshot().playback?.currentText).toBe(expected[index]);
        h.finishPlayback();
        await flush();
      }
      expect(h.played).toEqual(["file://0.mp3", "file://1.mp3", "file://2.mp3", "file://3.mp3"]);
      expect(h.session.getSnapshot().controller.kind).toBe("active");
    } finally {
      h.close();
      await flush();
    }
  });

  it("keeps automatic reading armed while a selection plays and new turns arrive during reconnect", async () => {
    const h = fixture({ testPlayer: true, streamingSynthesis: true });
    const selection = {
      markdown: "Do not read this. Read the selected sentence.",
      from: 18,
      skipCodeBlocks: false,
    };
    try {
      expect(h.session.enqueueSelection(selection)).toBe(false);
      await h.begin();
      const ready = h.ready();
      expect(h.session.enqueueSelection(selection)).toBe(true);
      await flush();
      expect(h.streamTexts).toEqual(["Read the selected sentence."]);
      expect(h.played).toEqual(["t3-read-aloud://audio/0.mp3"]);

      h.session.pause();
      h.access({ kind: "reconnecting" });
      const second = run(h.thread);
      h.apply("live", 11, [{ type: "run.created", run: second }]);
      h.apply("live", 12, [item(h.thread, { text: "The second reply. ", streaming: true })]);
      h.apply("live", 13, [item(h.thread, { text: "The second reply. " })]);
      const third = { ...second, id: RunId.make("third"), ordinal: 2 };
      h.apply("live", 14, [{ type: "run.created", run: third }]);
      h.apply("live", 15, [
        item(h.thread, { id: "third", runId: third.id, text: "The third reply." }),
      ]);
      await flush();
      expect(h.streamTexts).toEqual(["Read the selected sentence."]);
      h.access(ready);
      await flush();
      expect(h.streamTexts).toEqual(["Read the selected sentence."]);
      expect(h.played).toHaveLength(1);
      expect(h.session.getSnapshot().playback?.requested).toBe(false);

      h.tail.resolve();
      await flush();
      h.session.play();
      await flush();
      h.finishPlayback();
      await flush();
      expect(h.session.getSnapshot().playback?.currentText).toBe("The second reply.");
      h.finishPlayback();
      await flush();
      expect(h.session.getSnapshot().playback?.currentText).toBe("The third reply.");
      h.finishPlayback();
      await flush();
      expect(h.played).toEqual([
        "t3-read-aloud://audio/0.mp3",
        "t3-read-aloud://audio/1.mp3",
        "t3-read-aloud://audio/2.mp3",
      ]);
      expect(h.events.filter((event) => event === "acquire")).toHaveLength(1);
      expect(h.events.filter((event) => event === "marker")).toHaveLength(1);
    } finally {
      h.close();
      await flush();
    }
  });

  it.each(["stop", "permission", "route"] as const)(
    "drops a queued selection on %s before reconnecting",
    async (action) => {
      const h = fixture({ testPlayer: true, streamingSynthesis: true });
      try {
        await h.begin();
        const ready = h.ready();
        h.access({ kind: "reconnecting" });
        expect(
          h.session.enqueueSelection({
            markdown: "Do not play a canceled selection.",
            from: null,
            skipCodeBlocks: false,
          }),
        ).toBe(true);
        if (action === "stop") h.session.stopCurrent();
        if (action === "permission") h.access({ ...ready, permitted: false });
        if (action === "route") h.session.dispose();
        h.access(ready);
        await flush();
        expect(h.streamTexts).toEqual([]);
        expect(h.played).toEqual([]);
      } finally {
        h.close();
        await flush();
      }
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
    expect(h.events).not.toContain("play");
    expect(h.events).not.toContain("write");
    h.session.play();
    await flush();
    expect(h.events).toContain("play");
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

  it("keeps the reader active when manual replay takes audio during a handoff", async () => {
    const h = fixture();
    await h.begin();
    const held = h.session.suspendForRecording();
    h.revoke();
    expect(await held).toBe(true);
    expect(h.session.getSnapshot().controller.kind).toBe("active");
    expect(h.session.getSnapshot().failure).toBeNull();
    h.close();
    await flush();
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

  it("retries speech that failed before the new playback marker", async () => {
    const synthesize = vi
      .fn<(text: string) => Promise<Uint8Array>>()
      .mockRejectedValueOnce(new CloudTtsUnavailableError({}))
      .mockResolvedValue(mp3);
    const h = fixture({ synthesize });
    await h.begin();
    h.apply("live", 11, [runFact(h.thread), item(h.thread)]);
    await flush();

    expect(h.session.getSnapshot().failure).toBe("failed");
    expect(synthesize).toHaveBeenCalledTimes(1);
    expect(h.events).not.toContain("write");

    h.session.retry();
    await flush();

    expect(synthesize.mock.calls).toEqual([
      ["A complete answer that is long enough."],
      ["A complete answer that is long enough."],
    ]);
    expect(h.session.getSnapshot().failure).toBeNull();
    expect(h.events).toContain("write");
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
