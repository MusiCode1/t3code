import {
  CommandId,
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  ThreadApplicationFact,
  ThreadApplicationSource,
} from "@t3tools/client-runtime/state/threads";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadApplicationPublisher } from "../../../../../packages/client-runtime/src/state/threadApplications";
import {
  createReadAloudController,
  type ReadAloudAccess,
  type ReadAloudOutput,
  type ReadAloudState,
} from "./readAloudController";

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
  status?: "cancelled" | "interrupted" | "failed";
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
        runId: RunId.make("run"),
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: options.status ?? (options.streaming === true ? "running" : "completed"),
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
  let reject!: (error: Error) => void;
  const promise = new Promise<A>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function tool(thread: ScopedThreadRef, id: string, description?: string, status = "running") {
  const fact = item(thread, { id });
  if (fact.type !== "turn-item.updated") throw new Error("Not an item");
  const {
    type: _,
    messageId: _id,
    text: _text,
    streaming: _streaming,
    ...base
  } = fact.row.item as Extract<typeof fact.row.item, { type: "assistant_message" }>;
  return {
    ...fact,
    text: null,
    row: {
      ...fact.row,
      item: {
        ...base,
        type: "command_execution",
        input: "rm -rf secret",
        status: status as "running" | "completed",
        ...(description === undefined ? {} : { description }),
      },
    },
  } satisfies ThreadApplicationFact;
}
function setup(
  thread = ref(),
  onOutput?: (output: ReadAloudOutput) => void,
  toolDescriptions?: { enabled: () => boolean; now: () => number },
  canAnnounce = () => true,
  currentFacts: ReadonlyArray<ThreadApplicationFact> = [],
) {
  let publisher = makeThreadApplicationPublisher(thread, 0);
  publisher.progress(0, true, true);
  const outputs: ReadAloudOutput[] = [];
  const states: ReadAloudState[] = [];
  const markers: Array<
    ReturnType<typeof deferred<{ ref: ScopedThreadRef; snapshotSequence: number }>> & {
      signal: AbortSignal;
    }
  > = [];
  let mounted = 0;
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
      capabilities: { repositoryIdentity: false, cloudVoiceSynthesis: true },
    },
  };
  let accessListener: (() => void) | undefined;
  const controller = createReadAloudController({
    sessionId: "test",
    locale: "en",
    labels,
    canAnnounce,
    currentFacts: () => currentFacts,
    ...(toolDescriptions === undefined ? {} : { toolDescriptions }),
    mountThread: () => {
      mounted++;
      return () => {
        mounted--;
      };
    },
    access: () => access,
    watchAccess: (_ref, listener) => {
      accessListener = listener;
      return () => {
        accessListener = undefined;
      };
    },
    requestBoundary: (_ref, signal) => {
      expect(mounted).toBe(1);
      expect(publisher.observed).toBe(true);
      const marker = { ...deferred<{ ref: ScopedThreadRef; snapshotSequence: number }>(), signal };
      markers.push(marker);
      return marker.promise;
    },
    output: (output) => {
      outputs.push(output);
      onOutput?.(output);
    },
    stateChanged: (state) => states.push(state),
  });
  return {
    controller,
    thread,
    markers,
    outputs,
    states,
    get mounted() {
      return mounted;
    },
    get observed() {
      return publisher.observed;
    },
    ready() {
      if (access.kind !== "ready") throw new Error("Not ready");
      return access;
    },
    access(next: ReadAloudAccess) {
      access = next;
      accessListener?.();
    },
    apply(
      source: ThreadApplicationSource,
      sequence: number,
      facts: ReadonlyArray<ThreadApplicationFact>,
    ) {
      publisher.applied(source, sequence, facts);
    },
    progress(cursor: number, synchronized = true, available = true) {
      publisher.progress(cursor, synchronized, available);
    },
    replaceOwner() {
      publisher = makeThreadApplicationPublisher(thread, 10);
      publisher.progress(10, true, true);
    },
    segments() {
      return outputs.filter((output) => output.kind === "segment").map((output) => output.segment);
    },
    async boundary(sequence = 10, index = 0, markerRef = thread) {
      const marker = markers[index]!;
      marker.resolve({ ref: markerRef, snapshotSequence: sequence });
      await marker.promise;
    },
    close() {
      controller.disable();
      publisher.close();
    },
  };
}

// Causality gates prevent private history or unrelated output from reaching a speech port.
describe("read-aloud causal controller", () => {
  it("speaks a running tool's description only when enabled and never as a backlog", async () => {
    let enabled = false;
    let clock = 0;
    let replaying = false;
    const h = setup(
      ref(),
      undefined,
      { enabled: () => enabled, now: () => clock },
      () => !replaying,
    );
    const spoken = () => h.segments().map((segment) => segment.text);
    try {
      h.controller.enable(h.thread);
      h.progress(10);
      await h.boundary();
      clock = 10_000;
      h.apply("live", 11, [{ type: "run.created", run: run(h.thread) }]);
      h.progress(11);
      h.apply("live", 12, [tool(h.thread, "off", "Reading settings")]);
      h.progress(12);
      expect(spoken()).toEqual([]);
      h.apply("live", 13, [tool(h.thread, "off", "Reading settings", "completed")]);
      enabled = true;
      h.apply("live", 14, [tool(h.thread, "bare")]);
      h.apply("live", 15, [tool(h.thread, "first", "Running the tests")]);
      h.progress(15);
      expect(spoken()).toEqual(["Running the tests"]);
      h.apply("live", 16, [tool(h.thread, "first", "Running the tests", "completed")]);
      h.apply("live", 17, [tool(h.thread, "second", "Checking the diff")]);
      h.progress(17);
      clock = 60_000;
      h.apply("live", 18, [tool(h.thread, "second", "Checking the diff")]);
      h.apply("live", 19, [tool(h.thread, "third", "Building the app")]);
      h.progress(19);
      replaying = true;
      clock = 120_000;
      h.apply("live", 20, [tool(h.thread, "during-replay", "Reviewing the changes")]);
      h.progress(20);
      replaying = false;
      h.progress(21);
      expect(spoken()).toEqual(["Running the tests", "Building the app"]);
      expect(h.outputs.some((output) => output.kind === "cancel-item")).toBe(false);
    } finally {
      h.close();
    }
  });

  it.each(["enable", "disable"] as const)(
    "preserves the newer activation from a cancellation callback during %s",
    (transition) => {
      let restart = false;
      const h = setup(ref(), (output) => {
        if (output.kind === "cancel-generation" && restart) {
          restart = false;
          h.controller.enable(h.thread);
        }
      });
      try {
        h.controller.enable(h.thread);
        restart = true;
        if (transition === "enable") h.controller.enable(h.thread);
        else h.controller.disable();
        expect(h.controller.state.kind).toBe("pending");
        expect(h.mounted).toBe(1);
        expect(h.markers.filter((marker) => !marker.signal.aborted)).toHaveLength(1);
        h.controller.disable();
        expect(h.controller.state.kind).toBe("off");
        expect(h.mounted).toBe(0);
        expect(h.observed).toBe(false);
        expect(h.markers.every((marker) => marker.signal.aborted)).toBe(true);
      } finally {
        h.close();
      }
    },
  );

  it("stops remaining ranges when a segment callback cancels its item", async () => {
    let replaced = false;
    const h = setup(ref(), (output) => {
      if (output.kind === "segment" && !replaced) {
        replaced = true;
        h.apply("live", 12, [item(h.thread, { text: "Replacement." })]);
      }
    });
    try {
      h.controller.enable(h.thread);
      h.apply("live", 11, [
        { type: "run.created", run: run(h.thread) },
        item(h.thread, {
          text: "The first sentence is complete and sufficiently long. The second sentence is also complete and sufficiently long.",
        }),
      ]);
      h.progress(11);
      await h.boundary();
      expect(h.outputs.map((output) => output.kind)).toEqual(["segment", "cancel-item"]);
    } finally {
      h.close();
    }
  });

  it.each(["fresh", "continuation", "import", "restore", "unknown", undefined] as const)(
    "accepts only live new replies after the server boundary: %s",
    async (kind) => {
      const h = setup();
      try {
        h.controller.enable(h.thread);
        h.apply("live", 11, [
          {
            type: "run.created",
            run: {
              ...run(h.thread),
              dispatchProvenance:
                kind === undefined ? undefined : run(h.thread, kind).dispatchProvenance,
            },
          },
          item(h.thread),
        ]);
        expect(h.segments()).toEqual([]);
        await h.boundary();
        expect(h.segments()).toEqual([]);
        h.progress(11);
        expect(h.segments()).toHaveLength(kind === "fresh" || kind === "continuation" ? 1 : 0);
      } finally {
        h.close();
      }
    },
  );

  it.each(["catch-up", "socket-snapshot", "http-snapshot", "page", "live"] as const)(
    "does not promote first-seen old history from %s",
    async (source) => {
      const h = setup();
      try {
        h.controller.enable(h.thread);
        h.apply(source, 10, [{ type: "run.created", run: run(h.thread) }, item(h.thread)]);
        h.apply("live", 12, [{ type: "run.updated", run: run(h.thread) }, item(h.thread)]);
        h.progress(12);
        await h.boundary();
        expect(h.segments()).toEqual([]);
      } finally {
        h.close();
      }
    },
  );

  it.each(["running", "completed"] as const)(
    "joins a %s run without repeating its finished messages",
    async (status) => {
      const started = { ...run(ref()), status };
      const h = setup(ref(), undefined, undefined, undefined, [
        { type: "run.updated", run: started },
        item(ref(), { id: "old", text: "This was already finished." }),
        item(ref(), { id: "open", text: "This is still", streaming: true }),
      ]);
      try {
        h.controller.enable(h.thread);
        await h.boundary();
        h.apply("live", 11, [
          item(h.thread, { id: "old", text: "This was already finished." }),
          item(h.thread, { id: "open", text: "This is still being written." }),
          item(h.thread, { id: "later", text: "This came afterwards." }),
        ]);
        h.progress(11);
        expect(h.segments().map((segment) => segment.text)).toEqual(
          status === "running" ? ["This is still being written.", "This came afterwards."] : [],
        );
        h.controller.stopCurrent();
        h.apply("live", 12, [item(h.thread, { id: "stopped", text: "Not after a stop." })]);
        h.progress(12);
        expect(h.segments()).toHaveLength(status === "running" ? 2 : 0);
      } finally {
        h.close();
      }
    },
  );

  it("reads what follows a recording in the same run, not what it interrupted", async () => {
    const h = setup();
    try {
      h.controller.enable(h.thread);
      await h.boundary();
      h.apply("live", 11, [
        { type: "run.created", run: run(h.thread) },
        item(h.thread, { id: "open", text: "First sentence. Rest", streaming: true }),
      ]);
      h.progress(11);
      h.controller.stopCurrent();
      h.controller.continueReply();
      h.apply("live", 12, [
        item(h.thread, { id: "open", text: "First sentence. Rest of it." }),
        item(h.thread, { id: "answer", text: "An answer to the recording." }),
      ]);
      h.progress(12);
      expect(h.segments().map((segment) => segment.text)).toEqual([
        "First sentence.",
        "An answer to the recording.",
      ]);
    } finally {
      h.close();
    }
  });

  it("retains live-first pending proof through snapshots and noop cursor progress", async () => {
    const h = setup();
    try {
      h.controller.enable(h.thread);
      h.progress(0, false);
      h.apply("catch-up", 8, [
        { type: "run.created", run: { ...run(h.thread), id: RunId.make("old") } },
      ]);
      h.progress(8, true);
      h.apply("live", 11, [
        { type: "run.created", run: run(h.thread) },
        item(h.thread, { streaming: true }),
      ]);
      h.apply("http-snapshot", 11, [item(h.thread)]);
      await h.boundary();
      expect(h.segments()).toEqual([]);
      h.progress(12);
      expect(h.segments()).toHaveLength(1);
      const statusCount = h.states.length;
      h.apply("page", 12, [item(h.thread)]);
      expect(h.segments()).toHaveLength(1);
      expect(h.states).toHaveLength(statusCount);
    } finally {
      h.close();
    }
  });

  it("never promotes snapshot-first items even inside an eligible run", async () => {
    const h = setup();
    try {
      h.controller.enable(h.thread);
      h.apply("live", 11, [{ type: "run.created", run: run(h.thread) }]);
      h.apply("page", 11, [item(h.thread)]);
      h.apply("live", 12, [item(h.thread)]);
      h.progress(12);
      await h.boundary();
      expect(h.segments()).toEqual([]);
    } finally {
      h.close();
    }
  });

  it("keeps the final answer behind all segments of streaming commentary", async () => {
    const h = setup();
    try {
      const progress = "I am checking the current configuration.";
      const answer = "The configuration is correct.";
      h.controller.enable(h.thread);
      h.apply("live", 11, [
        { type: "run.created", run: run(h.thread) },
        item(h.thread, { phase: "commentary", streaming: true, text: progress + " Next" }),
        item(h.thread, { id: "final", phase: "final_answer", text: answer }),
      ]);
      h.progress(11);
      await h.boundary();
      expect(h.segments().map((segment) => segment.text)).toEqual([progress]);
      h.apply("live", 12, [
        item(h.thread, { phase: "commentary", text: progress + " Next step." }),
      ]);
      expect(h.segments().map((segment) => segment.text)).toEqual([progress, "Next step.", answer]);
    } finally {
      h.close();
    }
  });

  it.each([
    { phase: "commentary", status: "cancelled" },
    { phase: "commentary", status: "interrupted" },
    { phase: "commentary", status: "failed" },
    { phase: "commentary", delivery: "async" },
    { delivery: "async" },
    { visibility: "inherited" },
    { visibility: "synthetic" },
    { sourceThreadId: ThreadId.make("other") },
  ] satisfies ItemOptions[])("excludes aborted, async or nonlocal messages %j", async (options) => {
    const h = setup();
    try {
      h.controller.enable(h.thread);
      h.apply("live", 11, [{ type: "run.created", run: run(h.thread) }, item(h.thread, options)]);
      h.progress(11);
      await h.boundary();
      h.apply("live", 12, [item(h.thread, { sourceThreadId: options.sourceThreadId })]);
      expect(h.segments()).toEqual([]);
    } finally {
      h.close();
    }
  });

  it("reads Codex before classification and does not repeat text when its phase changes", async () => {
    const h = setup();
    try {
      h.controller.enable(h.thread);
      h.apply("live", 11, [
        { type: "run.created", run: run(h.thread) },
        item(h.thread, {
          phase: undefined,
          streaming: true,
          text: "A complete answer that is long enough. More",
        }),
      ]);
      h.progress(11);
      await h.boundary();
      expect(h.segments()).toHaveLength(1);
      h.apply("live", 12, [
        item(h.thread, {
          phase: "partial_answer",
          text: "A complete answer that is long enough. More",
          streaming: true,
        }),
      ]);
      expect(h.segments()).toHaveLength(1);
      h.apply("catch-up", 13, [
        item(h.thread, {
          phase: undefined,
          text: "A complete answer that is long enough. More",
          streaming: false,
        }),
      ]);
      expect(h.segments().map((segment) => segment.text)).toEqual([
        "A complete answer that is long enough.",
        "More",
      ]);
    } finally {
      h.close();
    }
  });

  it.each(["catch-up", "socket-snapshot", "http-snapshot", "page"] as const)(
    "preserves ranges through %s suffixes and cancels rollback before flush",
    async (source) => {
      const h = setup();
      try {
        h.controller.enable(h.thread);
        h.apply("live", 11, [
          { type: "run.created", run: run(h.thread) },
          item(h.thread, { streaming: true, text: "The first complete answer is here. Tail" }),
        ]);
        h.progress(11);
        await h.boundary();
        h.access({ kind: "reconnecting" });
        h.progress(11, false);
        h.apply(source, 12, [
          item(h.thread, {
            streaming: true,
            text: "The first complete answer is here. Tail continues. Final",
          }),
        ]);
        expect(h.segments()).toHaveLength(1);
        h.access({
          kind: "ready",
          permitted: true,
          configured: true,
          runDispatchProvenance: true,
          environment: {
            environmentId: h.thread.environmentId,
            label: "test",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "test",
            capabilities: { repositoryIdentity: false, cloudVoiceSynthesis: true },
          },
        });
        h.progress(12);
        expect(h.segments()).toHaveLength(2);
        expect(h.segments()[1]?.range.start).toBe(h.segments()[0]?.range.end);
        h.apply(source, 13, [item(h.thread, { text: "The first" })]);
        h.apply("live", 14, [
          item(h.thread, { text: "The first complete answer is here. Tail continues. Final" }),
        ]);
        expect(h.segments()).toHaveLength(2);
        expect(h.outputs.filter((output) => output.kind === "cancel-item")).toHaveLength(1);
      } finally {
        h.close();
      }
    },
  );

  it("does not treat an updated run as a new one", async () => {
    const h = setup();
    try {
      h.controller.enable(h.thread);
      h.apply("live", 11, [{ type: "run.updated", run: run(h.thread) }, item(h.thread)]);
      h.apply("live", 12, [{ type: "run.created", run: run(h.thread) }, item(h.thread)]);
      h.progress(12);
      await h.boundary();
      expect(h.segments()).toEqual([]);
    } finally {
      h.close();
    }
  });

  it("reads a progress update that first arrived as reasoning, never the reasoning", async () => {
    const h = setup();
    try {
      h.controller.enable(h.thread);
      const update = item(h.thread, { text: "Checking the configuration." });
      if (update.type !== "turn-item.updated" || update.row.item.type !== "assistant_message")
        throw new Error("Expected assistant item");
      h.apply("live", 11, [
        { type: "run.created", run: run(h.thread) },
        {
          ...update,
          text: null,
          row: {
            ...update.row,
            item: { ...update.row.item, type: "reasoning", text: "Private.", streaming: false },
          },
        },
      ]);
      h.progress(11);
      await h.boundary();
      expect(h.segments()).toEqual([]);
      h.apply("live", 12, [update]);
      h.progress(12);
      expect(h.segments().map((segment) => segment.text)).toEqual(["Checking the configuration."]);
    } finally {
      h.close();
    }
  });

  it("cancels a rewritten live candidate while its marker is still pending", async () => {
    const h = setup();
    try {
      h.controller.enable(h.thread);
      h.apply("live", 11, [
        { type: "run.created", run: run(h.thread) },
        item(h.thread, { streaming: true }),
      ]);
      h.apply("http-snapshot", 12, [item(h.thread, { text: "A different answer." })]);
      h.progress(12);
      await h.boundary();
      h.apply("live", 13, [item(h.thread)]);
      expect(h.segments()).toEqual([]);
      expect(h.outputs.filter((output) => output.kind === "cancel-item")).toHaveLength(1);
    } finally {
      h.close();
    }
  });

  it("accepts phase-less streaming without status churn", async () => {
    const h = setup();
    try {
      h.controller.enable(h.thread);
      h.apply("live", 11, [
        { type: "run.created", run: run(h.thread) },
        item(h.thread, {
          phase: undefined,
          streaming: true,
          text: "A complete answer that is long enough. Tail",
        }),
      ]);
      h.progress(11);
      await h.boundary();
      expect(h.segments()).toHaveLength(1);
      const count = h.states.length;
      h.apply("live", 12, [
        item(h.thread, {
          phase: undefined,
          streaming: true,
          text: "A complete answer that is long enough. Tail continues",
        }),
      ]);
      expect(h.states).toHaveLength(count);
      h.access({ ...h.ready(), configured: false });
      expect(h.outputs.at(-1)?.kind).toBe("cancel-generation");
      expect(h.controller.state).toEqual({ kind: "unavailable", reason: "configuration" });
    } finally {
      h.close();
    }
  });

  it("rejects a marker for another ref and does not request one on an unsupported server", async () => {
    const h = setup();
    try {
      const ready = h.ready();
      h.access({ ...ready, runDispatchProvenance: undefined });
      h.controller.enable(h.thread);
      expect(h.controller.state).toEqual({ kind: "unavailable", reason: "capability" });
      expect(h.markers).toHaveLength(0);
      expect(h.mounted).toBe(0);
      h.access(ready);
      h.controller.enable(h.thread);
      await h.boundary(10, 0, ref("other"));
      expect(h.controller.state).toEqual({ kind: "error", reason: "marker" });
      expect(h.markers[0]?.signal.aborted).toBe(true);
    } finally {
      h.close();
    }
  });

  it("ignores a late marker after off/on and releases both subscriptions", async () => {
    const h = setup();
    try {
      h.controller.enable(h.thread);
      h.controller.disable();
      expect(h.markers[0]?.signal.aborted).toBe(true);
      expect(h.observed).toBe(false);
      expect(h.mounted).toBe(0);
      h.controller.enable(h.thread);
      h.apply("live", 11, [{ type: "run.created", run: run(h.thread) }, item(h.thread)]);
      h.progress(11);
      await h.boundary(0, 0);
      expect(h.controller.state.kind).toBe("pending");
      expect(h.segments()).toEqual([]);
      await h.boundary(10, 1);
      expect(h.segments()).toHaveLength(1);
      h.controller.disable();
      const count = h.outputs.length;
      h.apply("live", 12, [item(h.thread)]);
      h.access({ kind: "unavailable", reason: "scope" });
      expect(h.outputs).toHaveLength(count);
      expect(h.mounted).toBe(0);
    } finally {
      h.close();
    }
  });

  it("waits for initial availability and cancels queued speech when the thread disappears", async () => {
    const h = setup();
    try {
      h.progress(0, false, false);
      h.controller.enable(h.thread);
      h.apply("live", 11, [{ type: "run.created", run: run(h.thread) }, item(h.thread)]);
      await h.boundary();
      expect(h.controller.state.kind).toBe("pending");
      expect(h.segments()).toEqual([]);
      h.progress(11);
      expect(h.controller.state.kind).toBe("active");
      expect(h.segments()).toHaveLength(1);
      h.progress(11, false, false);
      expect(h.controller.state).toEqual({ kind: "unavailable", reason: "thread" });
      expect(h.outputs.at(-1)?.kind).toBe("cancel-generation");
      expect(h.observed).toBe(false);
      expect(h.mounted).toBe(0);
      h.apply("live", 12, [item(h.thread)]);
      expect(h.segments()).toHaveLength(1);
    } finally {
      h.close();
    }
  });

  it.each([
    "owner",
    "cursor",
    "scope",
    "capability",
    "configuration",
    "identity",
    "server",
    "marker",
  ] as const)("cancels the pending generation on %s and rejects late work", async (loss) => {
    const h = setup();
    try {
      h.controller.enable(h.thread);
      if (loss === "owner") h.replaceOwner();
      else if (loss === "cursor") {
        h.progress(9);
        h.progress(1);
      } else if (loss === "marker") {
        h.markers[0]!.reject(new Error("unavailable"));
        await h.markers[0]!.promise.catch(() => {});
      } else {
        const ready = h.ready();
        h.access(
          loss === "scope"
            ? { ...ready, permitted: false }
            : loss === "capability"
              ? { ...ready, runDispatchProvenance: undefined }
              : loss === "configuration"
                ? { ...ready, configured: false }
                : loss === "server"
                  ? {
                      ...ready,
                      environment: { ...ready.environment, serverVersion: "replacement" },
                    }
                  : {
                      ...ready,
                      environment: {
                        ...ready.environment,
                        environmentId: EnvironmentId.make("other"),
                      },
                    },
        );
      }
      expect(h.controller.state.kind).toBe(loss === "marker" ? "error" : "unavailable");
      expect(h.markers[0]?.signal.aborted).toBe(true);
      if (loss !== "marker") await h.boundary();
      h.apply("live", 12, [{ type: "run.created", run: run(h.thread) }, item(h.thread)]);
      expect(h.segments()).toEqual([]);
      expect(h.mounted).toBe(0);
    } finally {
      h.close();
    }
  });

  it("isolates overlapping thread/run/item IDs across refs and generations", async () => {
    const left = setup(ref("left"));
    const right = setup(ref("right"));
    try {
      for (const h of [left, right]) {
        h.controller.enable(h.thread);
        h.apply("live", 11, [{ type: "run.created", run: run(h.thread) }, item(h.thread)]);
        h.progress(11);
        await h.boundary();
      }
      expect(left.segments()).toHaveLength(1);
      expect(right.segments()).toHaveLength(1);
      expect(left.segments()[0]?.id).not.toBe(right.segments()[0]?.id);
      left.controller.enable(right.thread);
      expect(left.outputs.filter((output) => output.kind === "cancel-generation")).toHaveLength(1);
      expect(left.controller.state).toEqual({ kind: "unavailable", reason: "identity" });
      expect(right.controller.state.kind).toBe("active");
    } finally {
      left.close();
      right.close();
    }
  });
});
