import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  type OrchestrationV2Command,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import { dispatchProvenance, withDispatchOrigin } from "./dispatchProvenance.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("Provenance is recorded before provider startup"),
} satisfies ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const makeTestLayer = (
  additionalAdapters: ReadonlyArray<ProviderAdapter.ProviderAdapter["Service"]> = [],
) =>
  Layer.mergeAll(
    layerDatabase,
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
    ProviderReplayHarness.layerWithRegistry(
      { name: "dispatch-provenance" },
      ProviderAdapterRegistry.layerFromAdapters([adapter, ...additionalAdapters]),
      { databaseLayer: layerDatabase, runEffectWorker: false },
    ),
  );
const layerTest = makeTestLayer();

it.effect.each(["starting", "preparing", "queued", "provider-switch"] as const)(
  "records dispatch provenance in the %s creation path and keeps it through lifecycle writes",
  (path) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:provenance");
      const created = yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create:provenance"),
        threadId,
        projectId: ProjectId.make("project:provenance"),
        title: "Dispatch provenance",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      if (path === "queued") {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("occupy:provenance"),
          threadId,
          messageId: MessageId.make("occupy:provenance"),
          text: "Earlier work",
          attachments: [],
          dispatchMode: { type: "defer_start" },
          createdBy: "user",
          creationSource: "web",
        });
      }
      if (path === "provider-switch") {
        const providerThreadId = ProviderThreadId.make("provider-thread:old-provenance");
        const thread = created.storedEvents.find(
          ({ event }) => event.type === "thread.created",
        )!.event;
        if (thread.type !== "thread.created") throw new Error("Missing thread");
        yield* store.apply({
          id: EventId.make("provider:provenance"),
          type: "provider-thread.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: providerThreadId,
            driver: adapter.driver,
            providerInstanceId: ProviderInstanceId.make("codex-previous"),
            providerSessionId: null,
            appThreadId: threadId,
            ownerNodeId: null,
            nativeThreadRef: null,
            nativeConversationHeadRef: null,
            status: "idle",
            firstRunOrdinal: null,
            lastRunOrdinal: null,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          },
        });
        yield* store.apply({
          id: EventId.make("active:provenance"),
          type: "thread.metadata-updated",
          threadId,
          occurredAt: now,
          payload: { ...thread.payload, activeProviderThreadId: providerThreadId },
        });
      }
      const command = {
        type: "message.dispatch" as const,
        commandId: CommandId.make("dispatch:provenance"),
        threadId,
        messageId: MessageId.make("message:provenance"),
        text: "New work",
        attachments: [],
        dispatchMode: {
          type: path === "preparing" ? ("defer_start" as const) : ("queue_after_active" as const),
        },
        createdBy: "agent" as const,
        creationSource: "mcp" as const,
      };
      const result = yield* orchestrator
        .dispatch(command)
        .pipe(withDispatchOrigin(command, "fresh"));
      const event = result.storedEvents.find(({ event }) => event.type === "run.created")?.event;
      assert.strictEqual(event?.type, "run.created");
      if (event?.type !== "run.created") throw new Error("Missing run");
      assert.deepEqual(event.payload.dispatchProvenance, {
        commandId: command.commandId,
        messageId: command.messageId,
        kind: "fresh",
      });
      assert.strictEqual(event.payload.status, path === "provider-switch" ? "starting" : path);
      const { dispatchProvenance: _dispatchProvenance, ...stale } = event.payload;
      yield* store.apply({
        ...event,
        id: EventId.make("lifecycle:provenance"),
        type: "run.updated",
        payload: { ...stale, status: "interrupted", completedAt: now },
      });
      assert.deepEqual(
        (yield* store.getThreadProjection(threadId)).runs.find((run) => run.id === stale.id)
          ?.dispatchProvenance,
        event.payload.dispatchProvenance,
      );
      if (path === "queued") {
        const followUp = {
          ...command,
          commandId: CommandId.make("requeue:provenance"),
          steerFollowUpOfRunId: stale.id,
        };
        const requeued = yield* orchestrator
          .dispatch(followUp)
          .pipe(withDispatchOrigin(followUp, "fresh"));
        const recycled = requeued.storedEvents.find(
          ({ event }) => event.type === "run.created",
        )?.event;
        if (recycled?.type !== "run.created") throw new Error("Missing requeued steer");
        assert.strictEqual(recycled.payload.dispatchProvenance?.kind, "continuation");
      }
    }).pipe(
      Effect.provide(
        path === "provider-switch"
          ? makeTestLayer([{ ...adapter, instanceId: ProviderInstanceId.make("codex-previous") }])
          : layerTest,
      ),
    ),
);

it.effect("a queued background wake is a continuation before it can drain", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:queued-provenance");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create:queued-provenance"),
      threadId,
      projectId: ProjectId.make("project:queued-provenance"),
      title: "Queued provenance",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "mobile",
      initialMessage: {
        messageId: MessageId.make("initial:queued-provenance"),
        text: "Work",
        attachments: [],
        workspaceStrategy: { type: "root" },
      },
    });
    const command = {
      type: "message.dispatch" as const,
      commandId: CommandId.make("wake:queued-provenance"),
      threadId,
      messageId: MessageId.make("wake:queued-provenance"),
      text: "Old background work finished",
      attachments: [],
      dispatchMode: { type: "queue_after_active" as const },
      createdBy: "agent" as const,
      creationSource: "provider" as const,
      notification: {
        source: { kind: "background_task" as const },
        outcome: "updated" as const,
        summary: "Old work",
      },
    };
    const result = yield* orchestrator.dispatch(command).pipe(withDispatchOrigin(command, "fresh"));
    const event = result.storedEvents.find(({ event }) => event.type === "run.created")?.event;
    if (event?.type !== "run.created") throw new Error("Missing queued wake");
    assert.strictEqual(event.payload.status, "queued");
    assert.strictEqual(event.payload.workStartedAt, undefined);
    assert.strictEqual(event.payload.dispatchProvenance?.kind, "continuation");
    const original = (yield* orchestrator.getThreadProjection(threadId)).runs[0];
    assert.strictEqual(original?.dispatchProvenance?.kind, "fresh");
  }).pipe(Effect.provide(layerTest)),
);

it("classifies only bound server origins as fresh, including agent and schedule inputs", () => {
  const command: Extract<OrchestrationV2Command, { type: "message.dispatch" }> = {
    type: "message.dispatch",
    commandId: CommandId.make("classify"),
    threadId: ThreadId.make("classify"),
    messageId: MessageId.make("classify"),
    text: "Work",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "mobile",
  };
  const origin = {
    commandId: command.commandId,
    threadId: command.threadId,
    messageId: command.messageId,
    kind: "fresh" as const,
  };
  assert.strictEqual(dispatchProvenance(command, undefined).kind, "unknown");
  assert.strictEqual(
    dispatchProvenance(command, { ...origin, messageId: MessageId.make("another") }).kind,
    "unknown",
  );
  assert.strictEqual(
    dispatchProvenance(command, { ...origin, threadId: ThreadId.make("another") }).kind,
    "unknown",
  );
  assert.strictEqual(
    dispatchProvenance(command, { ...origin, commandId: CommandId.make("another") }).kind,
    "unknown",
  );
  assert.strictEqual(dispatchProvenance(command, origin).kind, "fresh");
  assert.strictEqual(dispatchProvenance(command, origin, true).kind, "continuation");
  assert.strictEqual(
    dispatchProvenance({ ...command, createdBy: "agent", creationSource: "mcp" }, origin).kind,
    "fresh",
  );
  assert.strictEqual(
    dispatchProvenance({ ...command, scheduledTaskId: ScheduledTaskId.make("occurrence") }, origin)
      .kind,
    "fresh",
  );
  for (const field of [
    "restartContinuationOfRunId",
    "manualContinuationOfRunId",
    "usageLimitContinuationOfRunId",
    "steerFollowUpOfRunId",
  ] as const) {
    assert.strictEqual(
      dispatchProvenance({ ...command, [field]: RunId.make("previous") }, origin).kind,
      "continuation",
    );
  }
  assert.strictEqual(dispatchProvenance(command, { ...origin, kind: "import" }).kind, "import");
  assert.strictEqual(dispatchProvenance(command, { ...origin, kind: "restore" }).kind, "restore");
  assert.strictEqual(
    dispatchProvenance(
      {
        ...command,
        delegatedCompletion: { parentRunId: RunId.make("parent"), generation: 1, taskIds: [] },
      },
      origin,
    ).kind,
    "continuation",
  );
});

it.effect("new MCP messages and schedule occurrences carry fresh server proof through intake", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:external-provenance");
    const projectId = ProjectId.make("project:external-provenance");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create:external-provenance"),
      threadId,
      projectId,
      title: "External dispatch",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    const serviceLayer = ThreadManagementService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(Orchestrator.OrchestratorV2, orchestrator),
          // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Dispatch here only verifies enqueue and must never start a provider process.
          Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({}),
          ServerSettings.layerTest(),
          CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase)),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      for (const source of ["mcp", "schedule"] as const) {
        const input = {
          projectId,
          threadId,
          commandId: CommandId.make(`dispatch:${source}`),
          messageId: MessageId.make(`message:${source}`),
          text: "New work",
          attachments: [],
          mode: "queue" as const,
          createdBy: "agent" as const,
          creationSource: source === "mcp" ? ("mcp" as const) : ("server" as const),
          ...(source === "schedule"
            ? { scheduledTaskId: ScheduledTaskId.make("scheduled-occurrence") }
            : {}),
        };
        const result = yield* threads.sendToThread(input);
        assert.deepEqual(result.run.dispatchProvenance, {
          commandId: input.commandId,
          messageId: input.messageId,
          kind: "fresh",
        });
        assert.strictEqual(result.run.status, source === "mcp" ? "starting" : "queued");
      }
    }).pipe(Effect.provide(serviceLayer));
  }).pipe(Effect.provide(layerTest)),
);
