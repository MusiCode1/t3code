import {
  SandboxPermissionError,
  SandboxPermissionGrant,
  SandboxPermissionResult,
  ThreadId,
  type RunId,
  type SandboxPermissionAnswerInput,
  type SandboxPermissionItemResult,
  type SandboxPermissionRequest,
  type SandboxPermissionRequestInput,
  type SandboxPermissionRevokeInput,
  type SandboxPermissionState,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import type { McpThreadCaller } from "../mcp/McpInvocationContext.ts";
import { isLiveCallerShell } from "../mcp/threadAccess.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import * as PermissionHelper from "./PermissionHelper.ts";

const decisionWindowMs = 4 * 60_000;
const rateWindowMs = 60_000;
const maxRequestsPerWindow = 3;
const maxGrantsPerThread = 40;

const Stored = Schema.Struct({
  grants: Schema.Array(SandboxPermissionGrant),
  lastResult: Schema.NullOr(SandboxPermissionResult),
  approvedBefore: Schema.Boolean,
  attempts: Schema.Array(Schema.Number),
});
type Stored = typeof Stored.Type;
const StoredJson = Schema.fromJsonString(Stored);
const decodeStored = Schema.decodeUnknownEffect(StoredJson);
const encodeStored = Schema.encodeEffect(StoredJson);
const empty: Stored = { grants: [], lastResult: null, approvedBefore: false, attempts: [] };

interface Waiting {
  readonly request: SandboxPermissionRequest;
  readonly caller: McpThreadCaller;
  readonly runId: RunId;
  readonly result: Deferred.Deferred<SandboxPermissionResult, SandboxPermissionError>;
}

const permissionError = (code: SandboxPermissionError["code"], message: string) =>
  new SandboxPermissionError({ code, message });
const storageFailure = () =>
  permissionError("storage_failed", "Unable to read or save sandbox permissions.");
const missingRequest = () =>
  permissionError("not_found", "This sandbox permission request is no longer waiting.");
const missingThread = () => permissionError("not_found", "No live sandbox thread was found.");
export const disabled = () => permissionError("disabled", "Sandbox permissions are disabled.");
export const emptyState = (threadId: ThreadId): SandboxPermissionState => ({
  threadId,
  grants: [],
  pending: null,
  lastResult: null,
});

export class SandboxPermissions extends Context.Service<
  SandboxPermissions,
  {
    readonly request: (
      caller: McpThreadCaller,
      input: SandboxPermissionRequestInput,
    ) => Effect.Effect<SandboxPermissionResult, SandboxPermissionError>;
    readonly answer: (
      input: SandboxPermissionAnswerInput,
    ) => Effect.Effect<SandboxPermissionResult, SandboxPermissionError>;
    readonly revoke: (
      input: SandboxPermissionRevokeInput,
    ) => Effect.Effect<SandboxPermissionState, SandboxPermissionError>;
    readonly watch: (
      threadId: ThreadId,
    ) => Stream.Stream<SandboxPermissionState, SandboxPermissionError>;
    readonly changes: Stream.Stream<ThreadId>;
    readonly pending: (threadId: ThreadId) => Effect.Effect<SandboxPermissionRequest | null>;
    readonly cancelRun: (threadId: ThreadId, runId: RunId) => Effect.Effect<void>;
    readonly hasQueuedMount: (threadId: ThreadId) => Effect.Effect<boolean, SandboxPermissionError>;
    readonly deleteSandbox: <E>(
      threadId: ThreadId,
      remove: Effect.Effect<void, E>,
    ) => Effect.Effect<void, E | SandboxPermissionError>;
  }
>()("t3/sandboxPermissions/SandboxPermissions") {}

const make = Effect.fn("SandboxPermissions.make")(function* (helperExecutable: string) {
  const sql = yield* SqlClient.SqlClient;
  const projections = yield* ProjectionStoreV2;
  const helper = yield* PermissionHelper.make(helperExecutable);
  const random = yield* SecureRandom.SecureRandom;
  const lifetime = yield* Effect.scope;
  const locks = yield* KeyedLock.make<ThreadId>();
  const updates = yield* PubSub.sliding<ThreadId>(128);
  const waiting = new Map<ThreadId, Waiting>();
  const watchers = new Map<ThreadId, { readonly changes: PubSub.PubSub<void>; count: number }>();
  const notify = Effect.fnUntraced(function* (threadId: ThreadId) {
    const watcher = watchers.get(threadId);
    if (watcher !== undefined) yield* PubSub.publish(watcher.changes, undefined);
    yield* PubSub.publish(updates, threadId);
  });

  const subscribe = Effect.fnUntraced(function* (threadId: ThreadId) {
    const changes = yield* PubSub.sliding<void>(1);
    const watcher = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const existing = watchers.get(threadId);
        if (existing !== undefined) {
          existing.count++;
          return existing;
        }
        const added = { changes, count: 1 };
        watchers.set(threadId, added);
        return added;
      }),
      (entry) =>
        Effect.sync(() => {
          entry.count--;
          if (entry.count === 0) watchers.delete(threadId);
        }),
    );
    return yield* PubSub.subscribe(watcher.changes);
  });

  const read = Effect.fn("SandboxPermissions.read")(function* (threadId: ThreadId) {
    const [row] = yield* sql<{ readonly state_json: string }>`
      SELECT state_json FROM sandbox_permissions WHERE thread_id = ${threadId}
    `;
    return row === undefined ? empty : yield* decodeStored(row.state_json);
  }, Effect.mapError(storageFailure));

  const save = Effect.fn("SandboxPermissions.save")(function* (threadId: ThreadId, stored: Stored) {
    const json = yield* encodeStored(stored);
    yield* sql`
      INSERT INTO sandbox_permissions (thread_id, state_json, awaiting_delivery)
      VALUES (${threadId}, ${json}, ${stored.grants.some((grant) => grant.outcome === "next_turn") ? 1 : 0})
      ON CONFLICT (thread_id) DO UPDATE SET
        state_json = excluded.state_json, awaiting_delivery = excluded.awaiting_delivery
    `;
  }, Effect.mapError(storageFailure));

  const snapshot = (threadId: ThreadId, stored: Stored): SandboxPermissionState => ({
    threadId,
    pending: waiting.get(threadId)?.request ?? null,
    grants: stored.grants,
    lastResult: stored.lastResult,
  });

  const getLiveThread = Effect.fn("SandboxPermissions.getLiveThread")(function* (
    threadId: ThreadId,
  ) {
    const thread = yield* projections
      .getThreadShell(threadId)
      .pipe(Effect.mapError(storageFailure));
    if (thread === null || thread.deletedAt !== null) return yield* missingThread();
    return thread;
  });

  const finishWaiting = Effect.fn("SandboxPermissions.finishWaiting")(function* (
    entry: Waiting,
    status: "cancelled" | "expired",
  ) {
    const { threadId, requestId } = entry.request;
    if (waiting.get(threadId) !== entry) return;
    waiting.delete(threadId);
    const result: SandboxPermissionResult = { requestId, status, results: [] };
    yield* read(threadId).pipe(
      Effect.flatMap((stored) => save(threadId, { ...stored, lastResult: result })),
      Effect.onExit(() =>
        Deferred.succeed(entry.result, result).pipe(Effect.andThen(notify(threadId))),
      ),
    );
  });

  const request: SandboxPermissions["Service"]["request"] = Effect.fn("SandboxPermissions.request")(
    function* (caller, input) {
      const { threadId } = caller;
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const entry = yield* locks.withLock(
            threadId,
            Effect.gen(function* () {
              const thread = yield* getLiveThread(threadId);
              const runId = thread.activeRunId;
              if (runId === null || !isLiveCallerShell(thread, caller.providerInstanceId)) {
                return yield* missingThread();
              }
              const pending = waiting.get(threadId);
              if (pending?.runId === runId) {
                return yield* permissionError(
                  "pending",
                  "This thread already has a permission request waiting for an answer.",
                );
              }
              if (pending !== undefined) yield* finishWaiting(pending, "cancelled");
              const stored = yield* read(threadId);
              if (stored.approvedBefore && input.followUpReason === undefined) {
                return yield* permissionError(
                  "follow_up_required",
                  "Explain why these permissions were missing from the previously approved request.",
                );
              }
              const now = yield* Clock.currentTimeMillis;
              const attempts = stored.attempts.filter((attempt) => now - attempt < rateWindowMs);
              if (
                attempts.length >= maxRequestsPerWindow ||
                stored.grants.length + input.items.length > maxGrantsPerThread
              ) {
                return yield* permissionError(
                  "rate_limited",
                  "The thread has reached its sandbox request rate or active grant limit.",
                );
              }
              const items = yield* Effect.forEach(input.items, (spec) =>
                random.uuidV4().pipe(Effect.map((itemId) => ({ itemId, spec }))),
              );
              const entry = {
                request: {
                  threadId,
                  requestId: yield* random.uuidV4(),
                  createdAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
                  expiresAt: DateTime.formatIso(DateTime.makeUnsafe(now + decisionWindowMs)),
                  items,
                  ...(input.followUpReason === undefined
                    ? {}
                    : { followUpReason: input.followUpReason }),
                },
                caller,
                runId,
                result: yield* Deferred.make<SandboxPermissionResult, SandboxPermissionError>(),
              } satisfies Waiting;
              yield* save(threadId, { ...stored, attempts: [...attempts, now] });
              waiting.set(threadId, entry);
              yield* notify(threadId);
              return entry;
            }),
          );
          const wait = Effect.gen(function* () {
            const result = yield* Deferred.await(entry.result).pipe(
              Effect.timeoutOption(decisionWindowMs),
            );
            if (Option.isSome(result)) return result.value;
            yield* locks.withLock(threadId, finishWaiting(entry, "expired"));
            return yield* Deferred.await(entry.result);
          });
          return yield* restore(wait).pipe(
            Effect.onInterrupt(() =>
              locks.withLock(threadId, finishWaiting(entry, "cancelled")).pipe(Effect.ignore),
            ),
          );
        }),
      );
    },
  );

  const apply = Effect.fn("SandboxPermissions.apply")(function* (
    entry: Waiting,
    input: SandboxPermissionAnswerInput,
    approved: ReadonlySet<string>,
    stored: Stored,
  ) {
    const { threadId, requestId } = entry.request;
    const provisional = entry.request.items
      .filter(({ itemId }) => approved.has(itemId))
      .map((item) => ({
        requestId,
        item,
        outcome: "unknown" as const,
      }));
    // Record possible grants before invoking anything that can change the sandbox.
    yield* save(threadId, {
      ...stored,
      grants: [...stored.grants, ...provisional],
      approvedBefore: stored.approvedBefore || approved.size > 0,
    });
    waiting.delete(threadId);
    yield* notify(threadId);
    const grants = [...stored.grants];
    const results = yield* Effect.forEach(
      entry.request.items,
      (item): Effect.Effect<SandboxPermissionItemResult> => {
        if (!approved.has(item.itemId))
          return Effect.succeed({ itemId: item.itemId, outcome: "denied" });
        return helper({ operation: "apply", threadId, requestId, item }).pipe(
          Effect.map((reply) => {
            const itemId = item.itemId;
            if (reply.status === "error")
              return {
                itemId,
                outcome: "failed",
                code: reply.code,
                ...(reply.code === "vault_locked" && reply.actionUrl !== undefined
                  ? { actionUrl: reply.actionUrl }
                  : {}),
              };
            const outcome = reply.status === "ok" ? "applied" : reply.status;
            const delivery =
              reply.status === "ok" && reply.deliveryPath !== undefined
                ? { deliveryPath: reply.deliveryPath }
                : {};
            grants.push({ requestId, item, outcome, ...delivery });
            return {
              itemId,
              outcome,
              ...delivery,
              ...(outcome === "unknown" ? { code: "helper_failed" as const } : {}),
            };
          }),
        );
      },
    );
    const result = {
      requestId,
      status: "completed",
      results,
      ...(input.note === undefined ? {} : { note: input.note }),
    } satisfies SandboxPermissionResult;
    yield* save(threadId, {
      ...stored,
      grants,
      approvedBefore: stored.approvedBefore || approved.size > 0,
      lastResult: result,
    });
    return result;
  });

  const answer: SandboxPermissions["Service"]["answer"] = Effect.fn("SandboxPermissions.answer")(
    function* (input) {
      const { threadId, requestId } = input;
      const execution = locks.withLock(
        threadId,
        Effect.gen(function* () {
          const entry = waiting.get(threadId);
          if (entry?.request.requestId !== requestId) return yield* missingRequest();
          const now = yield* Clock.currentTimeMillis;
          if (now >= Date.parse(entry.request.expiresAt)) {
            yield* finishWaiting(entry, "expired");
            return yield* permissionError("expired", "This sandbox permission request expired.");
          }
          const decisions = new Map(
            input.decisions.map(({ itemId, approved }) => [itemId, approved]),
          );
          if (
            input.decisions.length !== entry.request.items.length ||
            decisions.size !== input.decisions.length ||
            entry.request.items.some(({ itemId }) => !decisions.has(itemId))
          ) {
            return yield* permissionError(
              "invalid_decisions",
              "Answer each item of this request exactly once.",
            );
          }
          const thread = yield* getLiveThread(threadId);
          if (
            thread.activeRunId !== entry.runId ||
            !isLiveCallerShell(thread, entry.caller.providerInstanceId)
          ) {
            yield* finishWaiting(entry, "cancelled");
            return yield* missingRequest();
          }
          const stored = yield* read(threadId);
          const approved = new Set(
            input.decisions.filter((decision) => decision.approved).map(({ itemId }) => itemId),
          );
          return yield* apply(entry, input, approved, stored).pipe(
            Effect.onExit((exit) =>
              Effect.gen(function* () {
                if (waiting.get(threadId) === entry) waiting.delete(threadId);
                yield* Deferred.done(entry.result, exit);
                yield* notify(threadId);
              }),
            ),
          );
        }),
      );
      // A paired client's socket can close after its approval has entered the server.
      return yield* Effect.forkIn(execution, lifetime).pipe(Effect.flatMap(Fiber.join));
    },
  );

  const revoke: SandboxPermissions["Service"]["revoke"] = Effect.fn("SandboxPermissions.revoke")(
    function* ({ threadId, requestId, itemId }) {
      return yield* locks.withLock(
        threadId,
        Effect.gen(function* () {
          yield* getLiveThread(threadId);
          const stored = yield* read(threadId);
          const grant = stored.grants.find(
            (candidate) => candidate.requestId === requestId && candidate.item.itemId === itemId,
          );
          if (grant === undefined)
            return yield* permissionError("not_found", "This sandbox permission was not found.");
          const reply = yield* helper({
            operation: "revoke",
            threadId,
            requestId,
            item: grant.item,
          });
          if (reply.status !== "ok")
            return yield* permissionError(
              "helper_failed",
              "The helper did not confirm removal. The permission can be revoked again.",
            );
          const updated = {
            ...stored,
            grants: stored.grants.filter((candidate) => candidate !== grant),
          };
          yield* save(threadId, updated);
          yield* notify(threadId);
          return snapshot(threadId, updated);
        }),
      );
    },
  );

  const reconcile = Effect.fn("SandboxPermissions.reconcile")(function* (threadId: ThreadId) {
    yield* locks.withLock(
      threadId,
      Effect.gen(function* () {
        const stored = yield* read(threadId);
        let updated = stored;
        for (const grant of stored.grants.filter((value) => value.outcome === "next_turn")) {
          const { item, requestId } = grant;
          const reply = yield* helper({ operation: "status", threadId, requestId, item });
          if (reply.status !== "ok" && reply.status !== "error") continue;
          const replacement: SandboxPermissionItemResult =
            reply.status === "error"
              ? { itemId: item.itemId, outcome: "failed", code: reply.code }
              : {
                  itemId: item.itemId,
                  outcome: "applied",
                  ...(reply.deliveryPath === undefined ? {} : { deliveryPath: reply.deliveryPath }),
                };
          updated = {
            ...updated,
            grants: updated.grants.flatMap<SandboxPermissionGrant>((candidate) =>
              candidate !== grant
                ? [candidate]
                : reply.status === "error"
                  ? []
                  : [
                      {
                        ...candidate,
                        outcome: "applied",
                        ...(reply.deliveryPath === undefined
                          ? {}
                          : { deliveryPath: reply.deliveryPath }),
                      },
                    ],
            ),
            lastResult:
              updated.lastResult?.requestId === requestId
                ? {
                    ...updated.lastResult,
                    results: updated.lastResult.results.map((result) =>
                      result.itemId === item.itemId ? replacement : result,
                    ),
                  }
                : updated.lastResult,
          };
        }
        if (updated === stored) return;
        yield* save(threadId, updated);
        yield* notify(threadId);
      }),
    );
  });

  yield* Effect.gen(function* () {
    const rows = yield* sql<{
      readonly thread_id: string;
    }>`SELECT thread_id FROM sandbox_permissions WHERE awaiting_delivery = 1`;
    yield* Effect.forEach(rows, ({ thread_id }) => reconcile(ThreadId.make(thread_id)), {
      concurrency: 4,
      discard: true,
    });
  }).pipe(
    Effect.catch(() => Effect.logWarning("Unable to reconcile queued sandbox permissions.")),
    Effect.repeat(Schedule.spaced("15 seconds")),
    Effect.forkScoped,
  );

  return SandboxPermissions.of({
    request,
    answer,
    revoke,
    watch: (threadId) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* subscribe(threadId);
          const current = read(threadId).pipe(Effect.map((stored) => snapshot(threadId, stored)));
          return Stream.concat(
            Stream.fromEffect(current),
            Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => current)),
          );
        }),
      ),
    pending: Effect.fn("SandboxPermissions.pending")((threadId) =>
      Effect.sync(() => waiting.get(threadId)?.request ?? null),
    ),
    cancelRun: Effect.fn("SandboxPermissions.cancelRun")(function* (threadId, runId) {
      if (waiting.get(threadId)?.runId !== runId) return;
      yield* locks
        .withLock(
          threadId,
          Effect.gen(function* () {
            const entry = waiting.get(threadId);
            if (entry?.runId === runId) yield* finishWaiting(entry, "cancelled");
          }),
        )
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Unable to record the cancelled sandbox permission request.", {
              threadId,
              runId,
              cause,
            }),
          ),
        );
    }),
    hasQueuedMount: Effect.fn("SandboxPermissions.hasQueuedMount")((threadId) =>
      read(threadId).pipe(
        Effect.map((stored) =>
          stored.grants.some(
            (grant) => grant.outcome === "next_turn" && grant.item.spec.type === "mount",
          ),
        ),
      ),
    ),
    changes: Stream.fromPubSub(updates),
    deleteSandbox: Effect.fn("SandboxPermissions.deleteSandbox")(
      <E>(threadId: ThreadId, remove: Effect.Effect<void, E>) =>
        locks.withLock(
          threadId,
          Effect.gen(function* () {
            const entry = waiting.get(threadId);
            if (entry !== undefined) yield* finishWaiting(entry, "cancelled");
            yield* remove;
            yield* sql`DELETE FROM sandbox_permissions WHERE thread_id = ${threadId}`.pipe(
              Effect.mapError(storageFailure),
            );
            yield* notify(threadId);
          }),
        ),
    ),
  });
});

export const layer = (helperExecutable: string) =>
  Layer.effect(SandboxPermissions, make(helperExecutable));
