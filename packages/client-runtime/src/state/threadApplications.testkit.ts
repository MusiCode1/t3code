import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  RunId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadStreamItem,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient, HttpClientResponse } from "effect/http";
import { PrimaryConnectionTarget } from "../connection/model.ts";
import { v2MessageRow, v2Now, v2ThreadId as THREAD_ID } from "./orchestrationV2TestFixtures.ts";
import { onThreadApplication, type ThreadApplication } from "./threads.ts";
import type { ThreadApplicationTestKit } from "./threads-sync.test.ts";

export function registerThreadApplicationTests({
  TARGET,
  BASE_PROJECTION,
  makeHarness,
  awaitSubscriptionCount,
  awaitThreadState,
  snapshot,
  synchronized,
  titleUpdated,
  deleted,
}: ThreadApplicationTestKit) {
  const applicationFixture = () => {
    const run: OrchestrationV2Run = {
      id: RunId.make("run:application"),
      threadId: THREAD_ID,
      ordinal: 1,
      providerInstanceId: BASE_PROJECTION.thread.providerInstanceId,
      modelSelection: BASE_PROJECTION.thread.modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make("prompt:application"),
      rootNodeId: null,
      activeAttemptId: null,
      status: "starting",
      requestedAt: v2Now,
      startedAt: null,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
      dispatchProvenance: {
        commandId: CommandId.make("dispatch:application"),
        messageId: MessageId.make("prompt:application"),
        kind: "fresh",
      },
    };
    const template = v2MessageRow("assistant:application", 2);
    if (template.item.type !== "user_message") throw new Error("Expected a message fixture");
    const assistant: Extract<OrchestrationV2TurnItem, { type: "assistant_message" }> = {
      ...template.item,
      type: "assistant_message",
      runId: run.id,
      text: "A complete answer.",
      messageId: MessageId.make("answer:application"),
      streaming: true,
    };
    const row: OrchestrationV2ProjectedTurnItem = { ...template, item: assistant };
    const message = {
      id: MessageId.make("answer:application"),
      threadId: THREAD_ID,
      runId: run.id,
      nodeId: null,
      role: "assistant" as const,
      text: "A complete answer.",
      attachments: [],
      streaming: true,
      createdAt: v2Now,
      updatedAt: v2Now,
      createdBy: "agent" as const,
      creationSource: "provider" as const,
    };
    const created: OrchestrationV2ThreadStreamItem = {
      kind: "event",
      sequence: 2,
      event: {
        id: EventId.make("created:application"),
        threadId: THREAD_ID,
        occurredAt: v2Now,
        type: "run.created",
        payload: run,
      },
    };
    const updated: OrchestrationV2ThreadStreamItem = {
      kind: "event",
      sequence: 3,
      event: {
        id: EventId.make("message:application"),
        threadId: THREAD_ID,
        occurredAt: v2Now,
        type: "message.updated",
        payload: message,
      },
    };
    const item = {
      kind: "event" as const,
      sequence: 4,
      event: {
        id: EventId.make("item:application"),
        threadId: THREAD_ID,
        occurredAt: v2Now,
        type: "turn-item.updated" as const,
        payload: assistant,
      },
    };
    return { run, row, message, created, updated, item };
  };

  const observeApplications = Effect.fnUntraced(function* () {
    const applications: ThreadApplication[] = [];
    const progress = yield* Queue.unbounded<Extract<ThreadApplication, { kind: "progress" }>>();
    const unsubscribe = yield* Effect.acquireRelease(
      Effect.sync(() =>
        onThreadApplication(
          { environmentId: TARGET.environmentId, threadId: THREAD_ID },
          (event) => {
            applications.push(event);
            if (event.kind === "progress") Queue.offerUnsafe(progress, event);
          },
        ),
      ),
      (unsubscribe) => Effect.sync(unsubscribe),
    );
    return { applications, progress, unsubscribe };
  });

  it.effect.each([true, false])(
    "observes every applied fact around a completion marker (run live: %s)",
    (runLive) =>
      Effect.gen(function* () {
        const { created, updated, item, run, row, message } = applicationFixture();
        const { applications, progress } = yield* observeApplications();
        const harness = yield* makeHarness({
          completionMarker: true,
          streamFor: () =>
            Stream.concat(
              Stream.make(
                snapshot(BASE_PROJECTION),
                ...(runLive ? [synchronized(), created] : [created, synchronized()]),
                updated,
                item,
                {
                  ...item,
                  sequence: 5,
                  event: {
                    ...item.event,
                    type: "turn-item.updated",
                    payload: {
                      ...item.event.payload,
                      type: "assistant_message",
                      messageId: MessageId.make("answer:application"),
                      streaming: true,
                      text: "",
                      textOmitted: true,
                    },
                  },
                },
                { kind: "unknown-event", sequence: 6, eventType: "future.event" },
                item,
                snapshot(
                  {
                    ...BASE_PROJECTION,
                    runs: [run],
                    messages: [message],
                    turnItems: [row.item],
                    visibleTurnItems: [row],
                  },
                  7,
                ),
                { kind: "unknown-event", sequence: 8, eventType: "future.event" },
              ),
              Stream.never,
            ),
        });
        const ready = yield* Queue.take(progress).pipe(
          Effect.repeat({
            until: (event) => event.cursor === 8 && event.synchronized,
          }),
        );
        expect(ready.available).toBe(true);
        const applied = applications.filter((event) => event.kind === "applied");
        expect(applied.map((event) => [event.source, event.sequence])).toEqual([
          [runLive ? "live" : "catch-up", 2],
          ["live", 3],
          ["live", 4],
          ["live", 5],
          ["socket-snapshot", 7],
        ]);
        expect(applied[0]?.facts[0]).toMatchObject({
          type: "run.created",
          run: { dispatchProvenance: { kind: "fresh" } },
        });
        expect(applied[3]?.facts[0]).toMatchObject({
          type: "turn-item.updated",
          text: "A complete answer.",
        });
        expect((yield* SubscriptionRef.get(harness.threadState)).sequence).toBe(7);
        if (!runLive)
          expect(
            applications.some(
              (event) => event.kind === "progress" && event.cursor === 2 && !event.synchronized,
            ),
          ).toBe(true);
      }),
  );

  it.effect(
    "does not announce a batch or advance its cursor when projection application fails",
    () =>
      Effect.gen(function* () {
        const { created, item } = applicationFixture();
        const { applications } = yield* observeApplications();
        const invalid = {
          ...item,
          sequence: 3,
          event: {
            ...item.event,
            get payload(): never {
              throw new Error("Invalid projection payload");
            },
          },
        };
        const harness = yield* makeHarness({
          completionMarker: true,
          streamFor: () =>
            Stream.concat(
              Stream.make(snapshot(BASE_PROJECTION), synchronized(), created, invalid),
              Stream.never,
            ),
        });
        yield* awaitThreadState(harness.observed, (state) => Option.isSome(state.error));
        expect(applications.filter((event) => event.kind === "applied")).toEqual([]);
        expect(applications.at(-1)).toMatchObject({
          kind: "progress",
          cursor: 1,
          synchronized: false,
        });
        expect(
          Option.getOrThrow((yield* SubscriptionRef.get(harness.threadState)).data).runs,
        ).toEqual([]);
      }),
  );

  it.effect.each(["socket", "http"] as const)(
    "keeps %s snapshot facts distinct from subsequent live facts and pages",
    (transport) =>
      Effect.gen(function* () {
        const { run, row, message, item } = applicationFixture();
        const projection = {
          ...BASE_PROJECTION,
          runs: [run],
          messages: [message],
          turnItems: [row.item],
          visibleTurnItems: [row],
        };
        const { applications, progress, unsubscribe } = yield* observeApplications();
        const other: ThreadApplication[] = [];
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            onThreadApplication(
              {
                environmentId: EnvironmentId.make("other-environment"),
                threadId: THREAD_ID,
              },
              (event) => other.push(event),
            ),
          ),
          (off) => Effect.sync(off),
        );
        const old = v2MessageRow("older:application", 1);
        const harness = yield* makeHarness({
          ...(transport === "http"
            ? {
                httpSnapshot: {
                  _tag: "present" as const,
                  snapshot: { snapshotSequence: 1, projection },
                  history: {
                    historyCursor: "older",
                    hasMoreHistory: true,
                    latestLocalTurnOrdinal: 2,
                  },
                },
              }
            : { socketSnapshots: true }),
          completionMarker: true,
          historyHttpClient: HttpClient.make((request) =>
            Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                Response.json({
                  snapshotSequence: 8,
                  items: [old],
                  nextCursor: null,
                  hasMoreHistory: false,
                }),
              ),
            ),
          ),
        });
        yield* awaitSubscriptionCount(harness, 1);
        if (transport === "socket")
          yield* Queue.offer(harness.inputs, {
            ...snapshot(projection),
            historyCursor: "older",
            hasMoreHistory: true,
            latestLocalTurnOrdinal: 2,
          });
        yield* Queue.offerAll(harness.inputs, [synchronized(), item]);
        yield* Queue.take(progress).pipe(
          Effect.repeat({ until: (event) => event.cursor === 4 && event.synchronized }),
        );
        expect(yield* harness.loadEarlier()).toEqual({ _tag: "loaded" });
        const applied = applications.filter((event) => event.kind === "applied");
        expect(applied.map((event) => event.source)).toEqual([
          transport === "http" ? "http-snapshot" : "socket-snapshot",
          "live",
          "page",
        ]);
        expect(applied[0]?.facts).toHaveLength(3);
        expect(applied[2]?.sequence).toBe(8);
        expect(other).toEqual([]);
        const otherHarness = yield* makeHarness({
          completionMarker: true,
          target: new PrimaryConnectionTarget({
            ...TARGET,
            environmentId: EnvironmentId.make("other-environment"),
          }),
        });
        const beforeOther = applications.length;
        yield* Queue.offerAll(otherHarness.inputs, [snapshot(projection), synchronized(), item]);
        yield* awaitThreadState(otherHarness.observed, (state) => state.sequence === 4);
        expect(applications).toHaveLength(beforeOther);
        expect(
          other.filter((event) => event.kind === "applied").map((event) => event.ref.environmentId),
        ).toEqual(["other-environment", "other-environment"]);
        const count = applications.length;
        unsubscribe();
        yield* Queue.offer(harness.inputs, titleUpdated("Finished", 9));
        yield* awaitThreadState(
          harness.observed,
          (state) => Option.getOrNull(state.data)?.thread.title === "Finished",
        );
        expect(applications).toHaveLength(count);
      }),
  );

  it.effect("advances past dropped updates without treating omitted bodies as text", () =>
    Effect.gen(function* () {
      const { item } = applicationFixture();
      const { applications, progress } = yield* observeApplications();
      const harness = yield* makeHarness({
        cached: BASE_PROJECTION,
        cachedHistory: { historyCursor: "older", hasMoreHistory: true, latestLocalTurnOrdinal: 10 },
      });
      yield* awaitThreadState(harness.observed, (state) => state.status === "live");
      yield* Queue.offerAll(harness.inputs, [
        { ...item, sequence: 8 },
        { kind: "unknown-event", sequence: 9, eventType: "future.event" },
      ]);
      yield* Queue.take(progress).pipe(
        Effect.repeat({ until: (event) => event.cursor === 9 && event.synchronized }),
      );
      expect(applications.filter((event) => event.kind === "applied")).toEqual([]);
      expect((yield* SubscriptionRef.get(harness.threadState)).sequence).toBe(7);
      const omitted: OrchestrationV2ThreadStreamItem = {
        ...item,
        sequence: 10,
        event: {
          ...item.event,
          type: "turn-item.updated",
          payload: {
            ...item.event.payload,
            type: "assistant_message",
            ordinal: 11,
            streaming: true,
            messageId: MessageId.make("unloaded-body"),
            text: "",
            textOmitted: true,
          },
        },
      };
      yield* Queue.offer(harness.inputs, omitted);
      yield* Queue.take(progress).pipe(Effect.repeat({ until: (event) => event.cursor === 10 }));
      expect(
        applications.filter((event) => event.kind === "applied").flatMap((event) => event.facts),
      ).toMatchObject([
        { type: "turn-item.updated", text: null, row: { item: { textOmitted: true } } },
      ]);
      yield* Queue.offer(harness.inputs, deleted(11));
      yield* awaitThreadState(harness.observed, (state) => state.status === "deleted");
      expect(applications.at(-1)).toMatchObject({
        kind: "progress",
        available: false,
        synchronized: false,
      });
    }),
  );

  it.effect(
    "acknowledges replay's boundary when the server omitted unknown stored event types",
    () =>
      Effect.gen(function* () {
        const { applications, progress } = yield* observeApplications();
        const harness = yield* makeHarness({
          cached: BASE_PROJECTION,
          completionMarker: true,
          streamFor: () =>
            Stream.concat(
              Stream.make({ kind: "synchronized" as const, sequence: 11 }),
              Stream.never,
            ),
        });
        yield* Queue.take(progress).pipe(
          Effect.repeat({ until: (event) => event.cursor === 11 && event.synchronized }),
        );
        expect((yield* SubscriptionRef.get(harness.threadState)).sequence).toBe(7);
        expect(applications.filter((event) => event.kind === "applied")).toEqual([]);
        yield* harness.replaceSession;
        yield* awaitSubscriptionCount(harness, 2);
        expect(yield* Ref.get(harness.lastSubscribeAfterSequence)).toBe(11);
      }),
  );

  it.effect("reports a replacement HTTP snapshot when a server cannot expand deferred turns", () =>
    Effect.gen(function* () {
      const row = v2MessageRow("deferred-anchor", 2);
      const anchor = {
        ...row.item,
        deferredWork: { cursor: "fold", itemCount: 1, lastOrdinal: 3, deferredTurn: true as const },
      };
      const { applications, progress } = yield* observeApplications();
      const harness = yield* makeHarness({
        cached: {
          ...BASE_PROJECTION,
          turnItems: [anchor],
          visibleTurnItems: [{ ...row, item: anchor }],
        },
        httpSnapshot: {
          _tag: "present",
          snapshot: {
            snapshotSequence: 10,
            projection: { ...BASE_PROJECTION, turnItems: [row.item], visibleTurnItems: [row] },
          },
        },
        historyHttpClient: HttpClient.make((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json({
                snapshotSequence: 9,
                items: [],
                nextCursor: null,
                hasMoreHistory: false,
              }),
            ),
          ),
        ),
      });
      yield* Queue.take(progress).pipe(Effect.repeat({ until: (event) => event.synchronized }));
      expect(yield* harness.loadWork(row.sourceItemId)).toEqual({ _tag: "loaded" });
      yield* awaitSubscriptionCount(harness, 2);
      expect(yield* Ref.get(harness.lastSubscribeAfterSequence)).toBe(10);
      expect(applications.filter((event) => event.kind === "applied")).toMatchObject([
        { source: "http-snapshot", sequence: 10, facts: [{ type: "turn-item.updated" }] },
      ]);
      expect(applications).toContainEqual(
        expect.objectContaining({ kind: "progress", cursor: 10, synchronized: false }),
      );
    }),
  );
}
