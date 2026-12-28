import type { RunId } from "@t3tools/contracts/baseSchemas";
import { DeviceToolUnavailableError } from "@t3tools/contracts/device";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { PhoneAction } from "@t3tools/contracts/phoneControl";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as DeviceService from "../../../device/DeviceService.ts";
import { replyRefusal } from "../../../device/phoneControl.ts";
import { replyBoundary, type ReplyBoundary } from "../../../device/phoneReply.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import type { McpThreadCaller } from "../../McpInvocationContext.ts";
import { loadCaller } from "../../threadAccess.ts";

const Entry = Context.Reference<
  | {
      readonly runId: RunId;
      readonly boundary: ReplyBoundary | undefined;
    }
  | undefined
>("t3/mcp/PhoneReplyEntry", { defaultValue: () => undefined });

const isFailure = Schema.is(OrchestratorMcpFailure);

// actsAsCaller may wait for a future run. Bind the call before that wait.
export const withPhoneReplyRun = Effect.fn("PhoneReply.withPhoneReplyRun")(function* <A, E, R>(
  payload: Schema.Json,
  handle: Effect.Effect<A, E, R>,
) {
  if (
    typeof payload !== "object" ||
    !payload ||
    !("action" in payload) ||
    payload.action !== "reply_send"
  ) {
    return yield* handle;
  }
  const { caller } = yield* loadCaller();
  if (!caller) return yield* handle;
  if (!caller.activeRunId) return yield* new DeviceToolUnavailableError({ reason: replyRefusal });
  const { phone } = yield* DeviceService.DeviceService;
  return yield* handle.pipe(
    Effect.provideService(Entry, {
      runId: caller.activeRunId,
      boundary: phone.preparedReply(caller.id),
    }),
    Effect.mapError((error) =>
      isFailure(error) && error.code === "parent_not_active"
        ? new DeviceToolUnavailableError({ reason: replyRefusal, cause: error })
        : error,
    ),
  );
});

export const requestPhone = Effect.fn("PhoneReply.requestPhone")(function* (
  caller: McpThreadCaller,
  action: PhoneAction,
  activeRunId: RunId | null,
) {
  const { phone } = yield* DeviceService.DeviceService;
  const { threadId } = caller;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  if (action.action === "reply_prepare") {
    const prepare = threads
      .getThreadRecords(threadId, ["runs"], {
        runStatuses: ["queued"],
        includeLatestRun: true,
      })
      .pipe(
        Effect.map(({ runs }) => replyBoundary(runs)),
        Effect.mapError(
          (cause) =>
            new DeviceToolUnavailableError({
              reason: "Reply preparation could not be verified.",
              cause,
            }),
        ),
      );
    return yield* phone.request(threadId, action, { prepare });
  }
  if (action.action !== "reply_send") return yield* phone.request(threadId, action);
  const entry = yield* Entry;
  if (!entry || entry.runId !== activeRunId || caller.subagent) {
    return yield* new DeviceToolUnavailableError({ reason: replyRefusal });
  }
  if (!entry.boundary) return yield* phone.request(threadId, action);
  const unavailable = (cause: unknown) =>
    new DeviceToolUnavailableError({ reason: replyRefusal, cause });
  const { runs, messages } = yield* threads
    .getThreadRecords(threadId, ["runs", "messages"], {
      runIds: [activeRunId],
      messageRunIds: [activeRunId],
      messageRoles: ["user"],
    })
    .pipe(Effect.mapError(unavailable));
  const run = runs[0];
  const message = messages.find((item) => item.id === run?.userMessageId);
  const shell = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
  if (
    !run ||
    run.id !== activeRunId ||
    !message ||
    run.providerInstanceId !== caller.providerInstanceId ||
    shell?.activeRunId !== activeRunId ||
    shell.archivedAt !== null ||
    shell.deletedAt !== null ||
    shell.providerInstanceId !== caller.providerInstanceId
  ) {
    return yield* new DeviceToolUnavailableError({ reason: replyRefusal });
  }
  return yield* phone.request(threadId, action, {
    send: { boundary: entry.boundary, run, message },
  });
});
