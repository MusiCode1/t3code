import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Orchestrator from "../Orchestrator.ts";
import * as RealtimeVoice from "../RealtimeVoice.ts";
import * as ProviderSessionManager from "../ProviderSessionManager.ts";
import * as TestClock from "effect/testing/TestClock";
import { makeProviderReplayGate } from "@t3tools/provider-testing/replayGate";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as CodexReplay from "effect-codex-app-server/replay";
import {
  CommandId,
  type OrchestrationV2ThreadProjection,
  ProviderDriverKind,
  type ThreadId,
} from "@t3tools/contracts";

import {
  ClaudeOrchestratorReplayHarness,
  makeClaudeRestartReplayHarness,
} from "../Adapters/ClaudeAdapterV2.testkit.ts";
import { CodexOrchestratorReplayHarness } from "../Adapters/CodexAdapterV2.testkit.ts";
import * as CodexAdapterV2Testkit from "../Adapters/CodexAdapterV2.testkit.ts";
import {
  type CursorAgentSdkReplayTranscript,
  CursorOrchestratorReplayHarness,
  makeCursorAgentSdkReplayRunner,
} from "../Adapters/CursorAdapterV2.testkit.ts";
import * as CursorAdapterV2Testkit from "../Adapters/CursorAdapterV2.testkit.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as EffectWorker from "../EffectWorker.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { provideDeterministicTestRuntime } from "./DeterministicRuntime.ts";
import {
  CLAUDE_MODEL_SELECTION,
  CODEX_MODEL_SELECTION,
  CURSOR_MODEL_SELECTION,
  materializeFixtureInput,
  type MaterializedOrchestratorFixtureInput,
  PROVIDER_THREAD_RESUME_FIRST_PROMPT,
  PROVIDER_THREAD_RESUME_SECOND_PROMPT,
} from "./fixtures/shared.ts";
import {
  assertAssistantTextIncludes,
  assertBaseProjection,
  assertConversationMessageRoles,
  assertRunOrdinals,
  assertSemanticProjectionIntegrity,
  assertTurnItemTypes,
  assertUserMessagesInclude,
  projectionFor,
} from "./fixtures/shared.ts";
import {
  runOrchestratorV2Scenario,
  type OrchestratorV2ScenarioResult,
} from "./OrchestratorScenario.ts";
import {
  layerProviderReplay,
  runOrchestratorV2ProviderReplayScenario,
} from "./ProviderReplayHarness.ts";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import { materializeReplayTranscriptRuntimeInstructions } from "./ReplayRuntimeInstructions.ts";
import {
  materializeReplayTranscriptWorkspace,
  readProviderReplayTranscript,
} from "@t3tools/provider-testing/replayTranscript";

const FIRST_FINAL = "provider thread resume fixture first turn complete";
const SECOND_FINAL = "provider thread resume fixture second turn complete";

const decodeCodexTranscript = Schema.decodeUnknownEffect(
  CodexReplay.CodexAppServerReplayTranscript,
);
const readRawTranscript = Effect.fn("readRecoveryTranscript")(function* (file: URL) {
  return yield* readProviderReplayTranscript(file);
});
const readCodexTranscript = Effect.fn("readCodexRecoveryTranscript")(function* (workspace: string) {
  const transcript = yield* readRawTranscript(
    new URL("./fixtures/provider_thread_resume/codex_transcript.ndjson", import.meta.url),
  );
  return yield* decodeCodexTranscript(materializeReplayTranscriptWorkspace(transcript, workspace));
});
const decodePromptPair = Schema.decodeUnknownEffect(Schema.Tuple([Schema.String, Schema.String]));
const readClaudeSubagentResumeTranscript = Effect.fn("readClaudeSubagentResumeTranscript")(
  function* () {
    return yield* ClaudeOrchestratorReplayHarness.decodeTranscript(
      yield* readRawTranscript(
        new URL(
          "./fixtures/claude_subagent_resume_after_restart/claude_transcript.ndjson",
          import.meta.url,
        ),
      ),
    );
  },
);
/** Remove the subagent's first run so restart cancels it after root settlement; resume carries the restart note. */
const readClaudeCancelledSubagentResumeTranscript = Effect.fn(
  "readClaudeCancelledSubagentResumeTranscript",
)(function* () {
  const recorded = yield* readRawTranscript(
    new URL(
      "./fixtures/claude_subagent_resume_after_restart/claude_transcript.ndjson",
      import.meta.url,
    ),
  );
  const frameField = (index: number, key: string): unknown => {
    const entry = recorded.entries[index];
    return entry?.type === "emit_inbound" && typeof entry.frame === "object" && entry.frame !== null
      ? Reflect.get(entry.frame, key)
      : undefined;
  };
  const indices = recorded.entries.map((_, index) => index);
  const firstSubagentFrame = indices.find(
    (index) => typeof frameField(index, "parent_tool_use_id") === "string",
  );
  const firstOutcome = indices.find(
    (index) => frameField(index, "subtype") === "task_notification",
  );
  const firstExit = recorded.entries.findIndex((entry) => entry.type === "runtime_exit");
  if (firstSubagentFrame === undefined || firstOutcome === undefined || firstExit < 0) {
    throw new Error("Expected the recorded subagent's first run.");
  }
  const entries = recorded.entries
    // A CLI exit settles the task; hold at query.open:2 until the crash snapshot instead.
    .filter(
      (_, index) => (index < firstSubagentFrame || index > firstOutcome) && index !== firstExit,
    )
    .map((entry) => {
      if (entry.type !== "expect_outbound" || entry.label !== "prompt.offer:2") return entry;
      const frame = entry.frame as {
        readonly message: { readonly message: { readonly content: string } };
      };
      return {
        ...entry,
        frame: {
          ...frame,
          message: {
            ...frame.message,
            message: {
              ...frame.message.message,
              content: [
                "Note: the T3 server restarted, and this background work was cancelled before it finished. It will not report back on its own, so resume or restart what you still need and wait for its result:",
                "- subagent: Audit src/math.ts (id a44c0ed810da9e4f3; resume it with SendMessage to 'a44c0ed810da9e4f3')",
                "",
                "User message:",
                frame.message.message.content,
              ].join("\n"),
            },
          },
        },
      };
    });
  return yield* ClaudeOrchestratorReplayHarness.decodeTranscript({ ...recorded, entries });
});
const readCursorTranscript = Effect.fn("readCursorRecoveryTranscript")(function* () {
  const transcript = yield* readRawTranscript(
    new URL("./fixtures/provider_thread_resume/cursor_transcript.ndjson", import.meta.url),
  );
  return yield* CursorOrchestratorReplayHarness.decodeTranscript(
    materializeReplayTranscriptRuntimeInstructions(transcript, {
      driver: ProviderDriverKind.make("cursor"),
      model: CURSOR_MODEL_SELECTION.model,
    }),
  );
});

function splitAfterFirstIdle(materialized: MaterializedOrchestratorFixtureInput) {
  const splitIndex = materialized.steps.findIndex((step) => step.type === "await_thread_idle");
  if (splitIndex < 0) {
    throw new Error("Expected fixture to contain await_thread_idle after the first turn.");
  }

  const phase1Steps = materialized.steps.slice(0, splitIndex + 1);
  const phase2Steps = materialized.steps.slice(splitIndex + 1);
  return {
    phase1Steps,
    phase2Steps,
    phase1Commands: phase1Steps.flatMap((step) => (step.type === "dispatch" ? [step.command] : [])),
    phase2Commands: phase2Steps.flatMap((step) => (step.type === "dispatch" ? [step.command] : [])),
  };
}

const runCursorRecovery = Effect.fn("runCursorRecovery")(function* (input: {
  readonly transcript: CursorAgentSdkReplayTranscript;
  readonly runner: ReturnType<typeof makeCursorAgentSdkReplayRunner>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tempDir = yield* Effect.acquireRelease(
    fs.makeTempDirectory({
      prefix: "t3-orchestration-v2-cursor-recovery-",
    }),
    (directory) => fs.remove(directory, { recursive: true, force: true }).pipe(Effect.orDie),
  );
  yield* fs.makeDirectory(tempDir, { recursive: true });
  const dbPath = path.join(tempDir, "state.sqlite");
  const materialized = yield* materializeFixtureInput({
    scenario: "provider_thread_resume",
    fixtureInput: {
      steps: [
        { type: "message", text: PROVIDER_THREAD_RESUME_FIRST_PROMPT },
        { type: "message", text: PROVIDER_THREAD_RESUME_SECOND_PROMPT },
      ],
    },
    driver: ProviderDriverKind.make("cursor"),
    modelSelection: CURSOR_MODEL_SELECTION,
  });
  const { phase1Commands, phase1Steps, phase2Commands, phase2Steps } =
    splitAfterFirstIdle(materialized);
  const options = {
    databaseLayer: SqlitePersistence.layerFromPath(dbPath).pipe(
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  };
  const harness = {
    ...CursorOrchestratorReplayHarness,
    makeProviderAdapterRegistryLayer: () =>
      CursorAdapterV2Testkit.layer(input.transcript, {
        runner: input.runner,
        assertCompleteOnFinalize: false,
      }),
  };

  yield* Effect.scoped(
    runOrchestratorV2ProviderReplayScenario(
      {
        name: "provider_thread_resume/cursor:first-runtime",
        transcript: input.transcript,
        commands: phase1Commands,
        steps: phase1Steps,
        projectionThreadIds: materialized.projectionThreadIds,
        runtimePolicyOverride: { cwd: tempDir },
      },
      harness,
      options,
    ),
  );

  const result = yield* Effect.scoped(
    runOrchestratorV2ProviderReplayScenario(
      {
        name: "provider_thread_resume/cursor:second-runtime",
        transcript: input.transcript,
        commands: phase2Commands,
        steps: phase2Steps,
        projectionThreadIds: materialized.projectionThreadIds,
        runtimePolicyOverride: { cwd: tempDir },
      },
      harness,
      // A real restart requeues effects, like checkpoint capture, the first runtime left running.
      { ...options, recoverOnStartup: true },
    ),
  );

  assertBaseProjection({
    result,
    transcript: input.transcript,
    runCount: 2,
    runStatuses: ["completed", "completed"],
  });
  const projection = projectionFor(result, input.transcript.scenario);
  assertSemanticProjectionIntegrity(projection);
  assertRunOrdinals(projection, [1, 2]);
  assertConversationMessageRoles(projection, ["user", "assistant", "user", "assistant"]);
  assertTurnItemTypes(projection, ["user_message", "assistant_message"]);
  assertUserMessagesInclude(projection, [
    PROVIDER_THREAD_RESUME_FIRST_PROMPT,
    PROVIDER_THREAD_RESUME_SECOND_PROMPT,
  ]);
  assertAssistantTextIncludes(projection, FIRST_FINAL);
  assertAssistantTextIncludes(projection, SECOND_FINAL);
  assert.lengthOf(projection.providerThreads, 1);
});

describe("orchestrator replay recovery", () => {
  it.effect.each([
    { kind: "approval", decision: "accept", stopWhileWaiting: false, startMode: "warm" },
    { kind: "approval", decision: "decline", stopWhileWaiting: true, startMode: "cold" },
    { kind: "approval", decision: "accept", stopWhileWaiting: false, startMode: "cancelled" },
    { kind: "question", decision: "accept", stopWhileWaiting: false, startMode: "prepared" },
    { kind: "mcp", decision: "accept", stopWhileWaiting: false, startMode: "warm" },
  ] as const)(
    "projects an early native voice request ($kind/$decision, $startMode) and keeps the run through call shutdown",
    ({ kind, decision, stopWhileWaiting, startMode }) =>
      Effect.gen(function* () {
        const workspace = yield* checkpointWorkspace("codex-live-handoff");
        const recorded = yield* readCodexTranscript(workspace);
        const firstTerminal = recorded.entries.findIndex(
          (entry) =>
            entry.type === "emit_inbound" &&
            typeof entry.frame === "object" &&
            entry.frame !== null &&
            Reflect.get(entry.frame, "method") === "turn/completed",
        );
        assert.isAtLeast(firstTerminal, 0);
        const firstRun = recorded.entries.slice(0, firstTerminal + 1).map((entry) => {
          if (entry.type !== "expect_outbound" || entry.label !== "turn/start") return entry;
          const frame = entry.frame as { readonly params: Record<string, unknown> };
          return {
            ...entry,
            frame: {
              ...frame,
              params: {
                ...frame.params,
                approvalPolicy: "untrusted",
                sandboxPolicy: { type: "readOnly" },
              },
            },
          };
        });
        const turnStart = firstRun.find(
          (entry) => entry.type === "expect_outbound" && entry.label === "turn/start",
        );
        if (turnStart?.type !== "expect_outbound") throw new Error("Missing first text turn");
        const nativeThread = (turnStart.frame as { readonly params: { readonly threadId: string } })
          .params.threadId;
        const expected = (id: number, method: string, params: object) =>
          ({ type: "expect_outbound", frame: { id, method, params } }) as const;
        const response = (id: number, result: object) =>
          ({ type: "emit_inbound", frame: { id, result } }) as const;
        const notification = (method: string, params: object) =>
          ({
            type: "emit_inbound",
            frame: { method, params: { threadId: nativeThread, ...params } },
          }) as const;
        const time = 1790295636;
        const turnId = "native-voice-turn";
        const userItem = (id: string, text: string) => ({
          type: "userMessage",
          id,
          clientId: null,
          content: [
            {
              type: "text",
              text: `<realtime_delegation>\n<input>${text}</input>\n<transcript_delta>private speech context</transcript_delta>\n</realtime_delegation>`,
              text_elements: [],
            },
          ],
        });
        const first = userItem("native-voice-item-1", "Count the sample files");
        const second = userItem("native-voice-item-2", "Include hidden files");
        const answer = {
          type: "agentMessage",
          id: "native-voice-answer",
          text: "Three files",
          phase: "final_answer",
          memoryCitation: null,
          delivery: null,
          questions: null,
        };
        const turn = {
          id: turnId,
          items: [],
          itemsView: "notLoaded",
          error: null,
          startedAt: time,
          completedAt: null,
          durationMs: null,
          status: "inProgress",
        };
        const command = {
          type: "commandExecution",
          id: "native-voice-command",
          pluginId: null,
          scriptPath: null,
          command: "printf '3'",
          cwd: workspace,
          processId: null,
          source: "agent",
          status: "inProgress",
          commandActions: [],
          aggregatedOutput: null,
          exitCode: null,
          durationMs: null,
        };
        const started = (item: object, offset: number) =>
          notification("item/started", { turnId, item, startedAtMs: time * 1000 + offset });
        const completed = (item: object, offset: number) =>
          notification("item/completed", { turnId, item, completedAtMs: time * 1000 + offset });
        const nextNativeTurn = "native-voice-turn-2";
        const nextTurn = { ...turn, id: nextNativeTurn, startedAt: time + 1 };
        const nextItem = userItem("native-voice-item-3", "Count one more sample");
        const followup = [
          notification("turn/started", { turn: nextTurn }),
          notification("item/started", {
            turnId: nextNativeTurn,
            item: nextItem,
            startedAtMs: (time + 1) * 1000 + 1,
          }),
          notification("item/completed", {
            turnId: nextNativeTurn,
            item: nextItem,
            completedAtMs: (time + 1) * 1000 + 2,
          }),
          notification("turn/completed", {
            turn: { ...nextTurn, status: "completed", completedAt: time + 2, durationMs: 1000 },
          }),
        ];
        const cold = startMode !== "warm";
        const prepare = startMode === "prepared";
        const policyRequestId = cold ? 4 : 7;
        const startRequestId = policyRequestId + (prepare ? 2 : 1);
        const stopRequestId = startRequestId + 1;
        const resumeFrame = recorded.entries.find(
          (entry) => entry.type === "expect_outbound" && entry.label === "thread/resume",
        );
        if (resumeFrame?.type !== "expect_outbound") throw new Error("Missing cold resume request");
        const coldResume = [
          ...firstRun.slice(0, 5),
          expected(3, "thread/resume", {
            ...(resumeFrame.frame as { readonly params: object }).params,
            approvalPolicy: "untrusted",
            approvalsReviewer: "user",
            sandbox: "read-only",
          }),
          {
            ...response(3, { thread: { id: nativeThread, updatedAt: time } }),
            label: "cold-resume",
            afterMs: 25_000,
          },
        ];
        const requestId = 100;
        const stopFrames = [
          expected(stopRequestId, "thread/realtime/stop", { threadId: nativeThread }),
          notification("thread/realtime/closed", {}),
          response(stopRequestId, {}),
        ];
        const question = {
          id: "count-hidden",
          header: "Hidden files",
          question: "Include hidden files?",
          options: [{ label: "Yes", description: "Count the hidden files" }],
        };
        const approval = notification("item/commandExecution/requestApproval", {
          turnId,
          itemId: command.id,
          startedAtMs: time * 1000 + 1,
          command: command.command,
          cwd: workspace,
          reason: "Synthetic voice approval",
          commandActions: [],
          availableDecisions: ["accept", "decline"],
        });
        const request =
          kind === "question"
            ? notification("item/tool/requestUserInput", {
                turnId,
                itemId: "native-voice-question",
                isBlocking: true,
                questions: [question],
              })
            : kind === "mcp"
              ? notification("mcpServer/elicitation/request", {
                  serverName: "example",
                  message: "Proceed with the request?",
                  mode: "form",
                  requestedSchema: { type: "object", properties: {} },
                })
              : approval;
        const requestResponse =
          kind === "question"
            ? { answers: { [question.id]: { answers: ["Yes"] } } }
            : kind === "mcp"
              ? { action: "accept", content: {} }
              : { decision };
        const readVoicePolicy = (id: number) => [
          expected(id, "thread/resume", { threadId: nativeThread, excludeTurns: true }),
          response(id, {
            approvalPolicy: "untrusted",
            approvalsReviewer: "user",
            sandbox: { type: "readOnly" },
          }),
        ];
        const transcript: CodexReplay.CodexAppServerReplayTranscript = {
          ...recorded,
          entries: [
            ...firstRun,
            ...(cold ? coldResume : []),
            ...readVoicePolicy(policyRequestId),
            ...(prepare ? readVoicePolicy(policyRequestId + 1) : []),
            expected(startRequestId, "thread/realtime/start", {
              threadId: nativeThread,
              transport: { type: "webrtc", sdp: "test-offer" },
              outputModality: "audio",
              version: "v3",
              prompt:
                "Speak only when the user addresses you in this voice conversation, or when answering a request they made by voice. " +
                "Do not greet proactively, narrate background activity, or speak responses to unrelated typed messages. " +
                "Use the language the user speaks. Delegate work requiring Codex tools to the backing agent and use its result to answer the voice request. " +
                "Before the user's spoken language is clear, use the app language (es).",
              delegationAckFiller: false,
            }),
            response(startRequestId, {}),
            {
              ...notification("thread/realtime/sdp", { sdp: "test-answer" }),
              ...(cold ? { label: "voice-sdp", afterMs: 22_000 } : {}),
            },
            notification("thread/realtime/transcript/done", {
              role: "user",
              text: "Can you hear me?",
            }),
            {
              ...notification("thread/realtime/transcript/done", {
                role: "user",
                text: "Count the sample files.",
              }),
              label: "first-voice-turn",
            },
            notification("turn/started", { turn }),
            { ...request, frame: { ...request.frame, id: requestId } },
            { ...started(first, 1), label: "first-voice-item" },
            completed(first, 2),
            started(command, 3),
            ...(stopWhileWaiting ? stopFrames : []),
            { type: "expect_outbound", frame: { id: requestId, result: requestResponse } },
            started(second, 4),
            completed(second, 5),
            completed(
              {
                ...command,
                status: "completed",
                exitCode: 0,
                durationMs: 1,
                aggregatedOutput: "3",
              },
              6,
            ),
            started({ ...answer, text: "" }, 7),
            notification("item/agentMessage/delta", { turnId, itemId: answer.id, delta: "Three" }),
            notification("item/agentMessage/delta", { turnId, itemId: answer.id, delta: " files" }),
            completed(answer, 8),
            notification("turn/completed", {
              turn: {
                ...turn,
                items: [answer],
                itemsView: "summary",
                status: "completed",
                completedAt: time + 1,
                durationMs: 1000,
              },
            }),
            ...(stopWhileWaiting ? [] : [...followup, ...stopFrames]),
          ],
        };
        const materialized = yield* materializeFixtureInput({
          scenario: "provider_thread_resume",
          fixtureInput: {
            steps: [{ type: "message", text: PROVIDER_THREAD_RESUME_FIRST_PROMPT }],
            runtimeMode: "approval-required",
          },
          driver: ProviderDriverKind.make("codex"),
          modelSelection: CODEX_MODEL_SELECTION,
        });
        const { phase1Commands, phase1Steps } = splitAfterFirstIdle(materialized);
        const threadId = materialized.projectionThreadIds[0]!;
        const gate = makeProviderReplayGate([
          "cold-resume",
          "voice-sdp",
          "first-voice-turn",
          "first-voice-item",
        ]);
        yield* Effect.addFinalizer(() => Effect.sync(() => gate.releaseAll()));
        const driver = yield* CodexReplay.makeReplayDriver(transcript, {
          beforeEmitInbound: (entry) =>
            Effect.promise((signal) => gate.beforeEmit(entry.label, signal)),
        });
        const scenario = {
          name: "codex-live-handoff",
          transcript,
          commands: phase1Commands,
          steps: phase1Steps,
          projectionThreadIds: materialized.projectionThreadIds,
          runtimePolicyOverride: { cwd: workspace },
        };
        const harness = {
          ...CodexOrchestratorReplayHarness,
          makeProviderAdapterRegistryLayer: () =>
            CodexAdapterV2Testkit.layer({ transcript, driver }),
        };
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const service = yield* RealtimeVoice.RealtimeVoice;
          const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
          const firstProjection = yield* runOrchestratorV2Scenario(scenario);
          const before = projectionFor(firstProjection, scenario.name);
          const beforeVoice = yield* Ref.get(driver.state);
          assert.isNull(beforeVoice.failure, beforeVoice.failure?.message);
          assert.lengthOf(before.runs, 1);
          assert.equal(before.runs[0]?.status, "completed");
          const sessionId = before.providerThreads[0]?.providerSessionId;
          if (sessionId == null) throw new Error("Missing text provider session");
          if (cold) {
            yield* sessions.release({ providerSessionId: sessionId, reason: "idle_timeout" });
            assert.isFalse(yield* sessions.isLive(sessionId));
          }
          const voiceInput = {
            threadId,
            callId: "c69d7353-a934-4214-94ae-0a0a88f1efe4",
            offer: "test-offer",
            language: "es",
          };
          if (startMode === "cancelled") {
            const preparing = yield* service
              .prepare(voiceInput)
              .pipe(Effect.flip, Effect.forkScoped);
            assert.isTrue(yield* Effect.promise(() => gate.waitForReached("cold-resume")));
            yield* service.stop(voiceInput);
            assert.equal((yield* Fiber.join(preparing)).reason, "signaling");
            assert.equal((yield* service.start(voiceInput).pipe(Effect.flip)).reason, "signaling");
            return;
          }
          const terminal = yield* orchestrator.streamStoredEventsFrom({ threadId }).pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "run.updated" &&
                event.payload.voiceCallId !== undefined &&
                event.payload.status === "completed",
            ),
            Stream.take(stopWhileWaiting ? 1 : 2),
            Stream.runCollect,
            Effect.forkScoped,
          );
          const pending = yield* orchestrator.streamStoredEventsFrom({ threadId }).pipe(
            Stream.map(({ event }) => event),
            Stream.filter((event) => event.type === "runtime-request.updated"),
            Stream.map((event) => event.payload),
            Stream.filter((request) => request.status === "pending"),
            Stream.runHead,
            Effect.forkScoped,
          );
          const cancelled = { ...voiceInput, callId: "81c2f3df-a14e-4ab1-b940-d4eee073ce20" };
          yield* service.stop(cancelled);
          assert.equal((yield* service.start(cancelled).pipe(Effect.flip)).reason, "signaling");
          if (prepare) {
            const preparing = yield* service.prepare(voiceInput).pipe(Effect.forkScoped);
            assert.isTrue(yield* Effect.promise(() => gate.waitForReached("cold-resume")));
            gate.release("cold-resume");
            yield* TestClock.adjust("25 seconds");
            yield* Fiber.join(preparing);
            assert.deepEqual(
              yield* Stream.runHead(service.subscribe(voiceInput)),
              Option.some({
                status: "closed",
              }),
            );
          }
          const starting = yield* service.start(voiceInput).pipe(Effect.forkScoped);
          if (cold) {
            if (!prepare) {
              assert.isTrue(yield* Effect.promise(() => gate.waitForReached("cold-resume")));
              gate.release("cold-resume");
              yield* TestClock.adjust("25 seconds");
            }
            assert.isTrue(yield* Effect.promise(() => gate.waitForReached("voice-sdp")));
            gate.release("voice-sdp");
            yield* TestClock.adjust("22 seconds");
          }
          const call = yield* Fiber.join(starting);
          assert.equal(call.callId, voiceInput.callId);
          assert.equal(call.answer, "test-answer");
          assert.deepEqual(yield* service.start(voiceInput), call);
          const subscribed = yield* Deferred.make<void>();
          const subscription = yield* service.subscribe(voiceInput).pipe(
            Stream.runForEach((event) =>
              event.status === "started" ? Deferred.succeed(subscribed, undefined) : Effect.void,
            ),
            Effect.forkScoped,
          );
          yield* Deferred.await(subscribed);
          assert.isTrue(yield* Effect.promise(() => gate.waitForReached("first-voice-turn")));
          yield* TestClock.adjust("121 seconds");
          assert.isTrue(yield* sessions.isLive(sessionId));
          assert.isNull((yield* Ref.get(driver.state)).failure);
          gate.release("first-voice-turn");
          assert.isTrue(yield* Effect.promise(() => gate.waitForReached("first-voice-item")));
          yield* TestClock.adjust("1 second");
          gate.release("first-voice-item");
          const pendingRequest = Option.getOrThrow(yield* Fiber.join(pending));
          if (stopWhileWaiting) {
            yield* service.stop(voiceInput);
            yield* service.stop(voiceInput);
          }
          const reply = {
            type: "runtime-request.respond",
            commandId: CommandId.make("command:voice-request-reply"),
            threadId,
            requestId: pendingRequest.id,
          } as const;
          if (kind === "question") {
            const projection = yield* orchestrator.getThreadProjection(threadId);
            const prompt = projection.turnItems.find(
              (item) => item.type === "user_input_request" && item.requestId === pendingRequest.id,
            );
            if (prompt?.type !== "user_input_request" || prompt.questions[0] === undefined) {
              throw new Error("Missing voice question");
            }
            yield* orchestrator.dispatch({
              ...reply,
              answers: { [prompt.questions[0].id]: ["Yes"] },
            });
          } else {
            yield* orchestrator.dispatch({ ...reply, decision });
          }
          const terminals = yield* Fiber.join(terminal);
          assert.lengthOf(terminals, stopWhileWaiting ? 1 : 2);
          if (!stopWhileWaiting) {
            yield* Fiber.interrupt(subscription);
            yield* TestClock.adjust("45 seconds");
            assert.deepEqual(
              yield* Stream.runHead(service.subscribe(voiceInput)),
              Option.some({
                status: "closed",
              }),
            );
          }
          const projection = yield* orchestrator.getThreadProjection(threadId);
          assert.lengthOf(projection.runs, stopWhileWaiting ? 2 : 3);
          if (!stopWhileWaiting) {
            const followupRun = projection.runs[2]!;
            assert.equal(followupRun.status, "completed");
            assert.equal(followupRun.voiceCallId, call.callId);
            assert.lengthOf(
              projection.attempts.filter((attempt) => attempt.runId === followupRun.id),
              1,
            );
            assert.deepEqual(
              projection.messages
                .filter((message) => message.runId === followupRun.id)
                .map((message) => message.text),
              ["Count one more sample"],
            );
          }
          const adopted = projection.runs[1]!;
          assert.equal(adopted.status, "completed");
          assert.equal(adopted.voiceCallId, call.callId);
          assert.isNull(adopted.checkpointId);
          assert.lengthOf(
            projection.attempts.filter((attempt) => attempt.runId === adopted.id),
            1,
          );
          assert.deepEqual(
            projection.messages
              .filter((message) => message.runId === adopted.id && message.role === "user")
              .map((message) => message.text),
            ["Count the sample files", "Include hidden files"],
          );
          assert.deepEqual(
            projection.messages
              .filter((message) => message.runId === adopted.id && message.role === "assistant")
              .map((message) => message.text),
            ["Three files"],
          );
          assert.lengthOf(
            projection.messages.filter((message) => message.voiceSource === "conversation"),
            1,
          );
          assert.lengthOf(
            projection.messages.filter((message) => message.text === "Count the sample files"),
            1,
          );
          const transcriptItems = projection.turnItems.filter(
            (item) => item.type === "user_message" && item.voiceSource === "conversation",
          );
          assert.deepEqual(
            transcriptItems.map((item) => ({
              runId: item.runId,
              ordinal: item.ordinal,
            })),
            [
              {
                runId: null,
                ordinal: 1 + Math.max(...before.turnItems.map((item) => item.ordinal)),
              },
            ],
            "The speech item follows the first text turn",
          );
          assert.isTrue(
            projection.turnItems.some(
              (item) =>
                item.runId === adopted.id &&
                item.type === "command_execution" &&
                item.status === "completed",
            ),
          );
          assert.deepEqual(yield* Ref.get(driver.state), {
            cursor: transcript.entries.length,
            failure: null,
          });
        }).pipe(
          Effect.provide(layerProviderReplay(scenario, harness)),
          Effect.provideService(HostProcess.Environment, {
            ...process.env,
            T3CODE_EXPERIMENTAL_CODEX_VOICE: "1",
          }),
        );
      }).pipe(
        provideDeterministicTestRuntime,
        Effect.provide(
          Layer.merge(IdAllocator.layer, NodeServices.layer).pipe(
            Layer.provideMerge(NodeCrypto.layer),
          ),
        ),
      ),
  );

  it.effect(
    "resumes a provider-native Codex thread after recreating the orchestrator runtime",
    () =>
      Effect.gen(function* () {
        // Use a throwaway checkpoint workspace; cold full-repo capture exceeds CI wait budgets.
        const workspace = yield* checkpointWorkspace("provider_thread_resume");
        const transcript = yield* readCodexTranscript(workspace);
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* Effect.acquireRelease(
          fs.makeTempDirectory({
            prefix: "t3-orchestration-v2-recovery-",
          }),
          (directory) => fs.remove(directory, { recursive: true, force: true }).pipe(Effect.orDie),
        );
        yield* fs.makeDirectory(tempDir, { recursive: true });
        const dbPath = path.join(tempDir, "state.sqlite");
        const driver = yield* CodexReplay.makeReplayDriver(transcript);
        const materialized = yield* materializeFixtureInput({
          scenario: "provider_thread_resume",
          fixtureInput: {
            steps: [
              { type: "message", text: PROVIDER_THREAD_RESUME_FIRST_PROMPT },
              { type: "message", text: PROVIDER_THREAD_RESUME_SECOND_PROMPT },
            ],
          },
          driver: ProviderDriverKind.make("codex"),
          modelSelection: CODEX_MODEL_SELECTION,
        });
        const { phase1Commands, phase1Steps, phase2Commands, phase2Steps } =
          splitAfterFirstIdle(materialized);

        const harness = {
          ...CodexOrchestratorReplayHarness,
          makeProviderAdapterRegistryLayer: () =>
            CodexAdapterV2Testkit.layer({ transcript, driver }),
        };
        const options = {
          databaseLayer: SqlitePersistence.layerFromPath(dbPath).pipe(
            Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        };

        yield* runOrchestratorV2ProviderReplayScenario(
          {
            name: "provider_thread_resume/codex:first-runtime",
            transcript,
            commands: phase1Commands,
            steps: phase1Steps,
            projectionThreadIds: materialized.projectionThreadIds,
            runtimePolicyOverride: { cwd: workspace },
          },
          harness,
          options,
        );

        const result = yield* runOrchestratorV2ProviderReplayScenario(
          {
            name: "provider_thread_resume/codex:second-runtime",
            transcript,
            commands: phase2Commands,
            steps: phase2Steps,
            projectionThreadIds: materialized.projectionThreadIds,
            runtimePolicyOverride: { cwd: workspace },
          },
          harness,
          { ...options, recoverOnStartup: true },
        );

        assertBaseProjection({
          result,
          transcript,
          runCount: 2,
          runStatuses: ["completed", "completed"],
        });
        const projection = projectionFor(result, transcript.scenario);
        assertSemanticProjectionIntegrity(projection);
        assertRunOrdinals(projection, [1, 2]);
        assertConversationMessageRoles(projection, ["user", "assistant", "user", "assistant"]);
        assertTurnItemTypes(projection, ["user_message", "assistant_message"]);
        assertUserMessagesInclude(projection, [
          PROVIDER_THREAD_RESUME_FIRST_PROMPT,
          PROVIDER_THREAD_RESUME_SECOND_PROMPT,
        ]);
        assertAssistantTextIncludes(projection, FIRST_FINAL);
        assertAssistantTextIncludes(projection, SECOND_FINAL);
        assert.lengthOf(projection.providerThreads, 1);
      }).pipe(
        provideDeterministicTestRuntime,
        Effect.provide(
          IdAllocator.layer.pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
  );

  it.effect(
    "resumes a provider-native Cursor thread after recreating the orchestrator runtime",
    () =>
      Effect.gen(function* () {
        const transcript = yield* readCursorTranscript();
        const runner = makeCursorAgentSdkReplayRunner(transcript);
        yield* runCursorRecovery({ transcript, runner });
        yield* runner.assertComplete;
      }).pipe(
        provideDeterministicTestRuntime,
        Effect.provide(
          IdAllocator.layer.pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
  );
  it.effect("keeps a Claude subagent resumed after a server restart in its own thread", () =>
    Effect.gen(function* () {
      const transcript = yield* readClaudeSubagentResumeTranscript();
      const [launchPrompt, resumePrompt] = yield* decodePromptPair(transcript.metadata?.prompts);
      const workspace = yield* checkpointWorkspace(transcript.scenario);
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* Effect.acquireRelease(
        fs.makeTempDirectory({ prefix: "t3-orchestration-v2-claude-recovery-" }),
        (directory) => fs.remove(directory, { recursive: true, force: true }).pipe(Effect.orDie),
      );
      const materialized = yield* materializeFixtureInput({
        scenario: transcript.scenario,
        fixtureInput: {
          steps: [
            { type: "message", text: launchPrompt },
            { type: "message", text: resumePrompt },
          ],
        },
        driver: ProviderDriverKind.make("claudeAgent"),
        modelSelection: CLAUDE_MODEL_SELECTION,
      });
      const { phase1Commands, phase1Steps, phase2Commands, phase2Steps } =
        splitAfterFirstIdle(materialized);
      const { harness, assertComplete } = makeClaudeRestartReplayHarness(transcript);
      const options = {
        databaseLayer: SqlitePersistence.layerFromPath(path.join(tempDir, "state.sqlite")).pipe(
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      };

      yield* Effect.scoped(
        runOrchestratorV2ProviderReplayScenario(
          {
            name: `${transcript.scenario}:first-runtime`,
            transcript,
            commands: phase1Commands,
            steps: phase1Steps,
            projectionThreadIds: materialized.projectionThreadIds,
            runtimePolicyOverride: { cwd: workspace },
          },
          harness,
          options,
        ),
      );
      const result = yield* Effect.scoped(
        runOrchestratorV2ProviderReplayScenario(
          {
            name: `${transcript.scenario}:second-runtime`,
            transcript,
            commands: phase2Commands,
            steps: phase2Steps,
            projectionThreadIds: materialized.projectionThreadIds,
            runtimePolicyOverride: { cwd: workspace },
          },
          harness,
          { ...options, recoverOnStartup: true },
        ),
      );
      yield* assertComplete;

      const projection = projectionFor(result, transcript.scenario);
      assertSemanticProjectionIntegrity(projection);
      assert.lengthOf(projection.subagents, 1);
      const subagent = projection.subagents[0];
      assert.equal(subagent?.status, "completed");
      const childThreads = [...result.projections.values()].filter(
        (candidate) => candidate.thread.lineage.parentThreadId === projection.thread.id,
      );
      assert.lengthOf(childThreads, 1);
      const child = childThreads[0];
      assert.equal(child?.thread.id, subagent?.childThreadId);
      assert.deepEqual(child?.thread.modelSelection, {
        instanceId: CLAUDE_MODEL_SELECTION.instanceId,
        model: "claude-sonnet-5",
      });

      const conversation = (child?.turnItems ?? [])
        .toSorted((left, right) => left.ordinal - right.ordinal)
        .flatMap((item) =>
          item.type === "user_message" || item.type === "assistant_message"
            ? [`${item.type === "user_message" ? "user" : "assistant"}:${item.text}`]
            : [],
        );
      const launchTask = conversation[0];
      assert.deepEqual(
        conversation.map((entry) => entry.slice(0, entry.indexOf(":"))),
        ["user", "assistant", "user", "assistant"],
      );
      assert.include(launchTask, "Your job is just the file");
      assert.include(conversation[1], "is 1 line long");
      assert.include(conversation[2], "Look again at");
      assert.include(conversation[3], "Bug/edge case found and fixed");
      const childCommands = (child?.turnItems ?? []).filter(
        (item) => item.type === "command_execution",
      );
      assert.lengthOf(childCommands, 3);
      assert.isFalse(
        projection.turnItems.some(
          (item) => item.type === "assistant_message" && item.text.includes("Bug/edge case found"),
        ),
        "the resumed subagent's reply leaked into the parent thread",
      );
    }).pipe(
      provideDeterministicTestRuntime,
      Effect.provide(
        IdAllocator.layer.pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );
  it.effect("reopens the thread of a Claude subagent the restart cancelled when resumed", () =>
    Effect.gen(function* () {
      const transcript = yield* readClaudeCancelledSubagentResumeTranscript();
      const [launchPrompt, resumePrompt] = yield* decodePromptPair(transcript.metadata?.prompts);
      const workspace = yield* checkpointWorkspace(transcript.scenario);
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* Effect.acquireRelease(
        fs.makeTempDirectory({ prefix: "t3-orchestration-v2-claude-recovery-" }),
        (directory) => fs.remove(directory, { recursive: true, force: true }).pipe(Effect.orDie),
      );
      const materialized = yield* materializeFixtureInput({
        scenario: transcript.scenario,
        fixtureInput: {
          steps: [
            { type: "message", text: launchPrompt },
            { type: "message", text: resumePrompt },
          ],
        },
        driver: ProviderDriverKind.make("claudeAgent"),
        modelSelection: CLAUDE_MODEL_SELECTION,
      });
      const { phase1Commands, phase1Steps, phase2Commands, phase2Steps } =
        splitAfterFirstIdle(materialized);
      const { harness, assertComplete } = makeClaudeRestartReplayHarness(transcript);
      const options = {
        databaseLayer: SqlitePersistence.layerFromPath(path.join(tempDir, "state.sqlite")).pipe(
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      };
      const childThreadOf = (result: OrchestratorV2ScenarioResult, parentThreadId: ThreadId) =>
        [...result.projections.values()].find(
          (candidate) => candidate.thread.lineage.parentThreadId === parentThreadId,
        );
      const childRootStatus = (child: OrchestrationV2ThreadProjection | undefined) =>
        child?.nodes.find((node) => node.kind === "root_turn" && node.runId === null)?.status;

      const snapshotPath = path.join(tempDir, "restart-state.sqlite");
      const beforeScenario = {
        name: `${transcript.scenario}:cancelled-first-runtime`,
        transcript,
        commands: phase1Commands,
        steps: phase1Steps,
        projectionThreadIds: materialized.projectionThreadIds,
        runtimePolicyOverride: { cwd: workspace },
      };
      const before = yield* Effect.scoped(
        Effect.gen(function* () {
          const result = yield* runOrchestratorV2Scenario(beforeScenario);
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          yield* worker.drain();
          // Preserve the orphan before scoped teardown settles its provider work.
          const sql = yield* SqlClient.SqlClient;
          yield* sql`VACUUM INTO ${snapshotPath}`;
          return result;
        }).pipe(
          Effect.provide(
            Layer.merge(
              layerProviderReplay(beforeScenario, harness, options),
              options.databaseLayer,
            ),
          ),
        ),
      );
      const settled = projectionFor(before, transcript.scenario);
      assert.equal(settled.subagents[0]?.status, "running");
      assert.equal(childRootStatus(childThreadOf(before, settled.thread.id)), "running");

      const result = yield* Effect.scoped(
        runOrchestratorV2ProviderReplayScenario(
          {
            name: `${transcript.scenario}:cancelled-second-runtime`,
            transcript,
            commands: phase2Commands,
            steps: phase2Steps,
            projectionThreadIds: materialized.projectionThreadIds,
            runtimePolicyOverride: { cwd: workspace },
          },
          harness,
          {
            databaseLayer: SqlitePersistence.layerFromPath(snapshotPath).pipe(
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
            recoverOnStartup: true,
            continueThreadsAfterServerUpdate: false,
          },
        ),
      );
      yield* assertComplete;

      const projection = projectionFor(result, transcript.scenario);
      assertSemanticProjectionIntegrity(projection);
      assert.equal(projection.subagents[0]?.status, "completed");
      const child = childThreadOf(result, projection.thread.id);
      assert.equal(child?.thread.id, projection.subagents[0]?.childThreadId);
      assert.equal(childRootStatus(child), "completed");
      const conversation = (child?.turnItems ?? [])
        .toSorted((left, right) => left.ordinal - right.ordinal)
        .flatMap((item) =>
          item.type === "user_message" || item.type === "assistant_message"
            ? [`${item.type === "user_message" ? "user" : "assistant"}:${item.text}`]
            : [],
        );
      assert.deepEqual(
        conversation.map((entry) => entry.slice(0, entry.indexOf(":"))),
        ["user", "user", "assistant"],
      );
      assert.include(conversation[0], "Your job is just the file");
      assert.include(conversation[1], "Look again at");
      assert.include(conversation[2], "Bug/edge case found and fixed");
      assert.lengthOf(
        (child?.turnItems ?? []).filter((item) => item.type === "command_execution"),
        2,
      );
    }).pipe(
      provideDeterministicTestRuntime,
      Effect.provide(
        IdAllocator.layer.pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );
});
