import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { ProviderTurnId } from "@t3tools/contracts/baseSchemas";
import type { AcpSubagentTranscriptEntry } from "@t3tools/provider-acp/server/adapter";
import type { AcpVoiceTurnEmitter } from "@t3tools/provider-acp/server/realtimeVoice";
import {
  ProviderAdapterRuntimePolicy,
  type ProviderAdapterTurnInput,
  type ProviderAdapterVoiceHandoff,
} from "@t3tools/provider-core/server/ProviderAdapter";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import { expect } from "vite-plus/test";
import { MICROPHONE_FRAME_BYTES } from "./core/microphoneBuffer.ts";
import { loadAntigravityLive } from "./load.ts";

const speech = (value: number) => new Uint8Array(3 * MICROPHONE_FRAME_BYTES).fill(value);

// Behaves like agy 1.6.4: refuses voice while loading, then opens a silent microphone connection
// and a speaker connection that repeats what it heard.
const FAKE_AGY = `#!${process.execPath}
const net = require("node:net"), fs = require("node:fs"), path = require("node:path");
const [host, port] = process.env.ANTIGRAVITY_MIC.split(":");
const data = path.join(process.env.HOME, ".gemini", "antigravity-cli");
const convIdx = process.argv.indexOf("--conversation");
const sessionId = convIdx >= 0 ? process.argv[convIdx + 1] : "session-1";
fs.writeFileSync(path.join(data, "launch.json"), JSON.stringify({ pid: process.pid, args: process.argv.slice(2) }));
const logDir = path.join(data, "brain", sessionId, ".system_generated", "logs");
const transcriptFile = path.join(logDir, "transcript.jsonl");
const voiceChatsDir = path.join(data, "voice_chats");
let wroteWork = false;
process.on("SIGTERM", () => {
  if (wroteWork) {
    fs.mkdirSync(voiceChatsDir, { recursive: true });
    fs.writeFileSync(path.join(voiceChatsDir, sessionId + ".json"), JSON.stringify({
      chats: [{
        lines: [
          { role: "ROLE_USER", text: "תריץ בדיקה." },
          { role: "ROLE_VOICE", text: "מריץ את הבדיקה עכשיו." },
          { role: "ROLE_HANDOFF" },
          { role: "ROLE_USER", text: "תודה רבה" },
          { role: "ROLE_VOICE", text: "בשמחה!" },
        ]
      }]
    }));
  }
  process.exit(0);
});
process.stdin.setRawMode(true);
let typed = "", attempts = 0;
process.stdin.on("data", (key) => {
  if (String(key) !== "\\r") { typed += key; process.stdout.write("\\x1b[1m" + key + "\\x1b[0m"); return; }
  if (typed !== "/voice live") process.exit(3);
  typed = "";
  if (++attempts === 1) return void process.stdout.write("Live mode isn't available in this session.");
  const speaker = net.connect(port, host), microphone = net.connect(port, host);
  speaker.write("JETSKI-AUDIO/1 speaker rate=24000\\n");
  microphone.on("data", (pcm) => {
    if (!pcm.some((byte) => byte !== 0)) return;
    const header = Buffer.from("A\\0\\0\\0\\0", "latin1");
    header.writeUInt32LE(pcm.length, 1);
    speaker.write(Buffer.concat([header, pcm, Buffer.from("C\\0\\0\\0\\0", "latin1")]));
    if (pcm.includes(55) && !wroteWork) {
      wroteWork = true;
      fs.mkdirSync(logDir, { recursive: true });
      fs.appendFileSync(transcriptFile, [
        JSON.stringify({ step_index: 2, type: "USER_INPUT", created_at: "2026-12-25T18:49:23Z", content: '<talker_agent_context>\\n[2026-12-25] user: "תריץ בדיקה"\\n</talker_agent_context>' }),
        JSON.stringify({ step_index: 3, type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name: "run_command", args: { CommandLine: '"echo ok"' } }] }),
      ].join("\\n") + "\\n");
    }
    if (pcm.includes(56) && wroteWork) {
      fs.appendFileSync(transcriptFile, [
        JSON.stringify({ step_index: 4, type: "GENERIC", status: "DONE", content: "ok" }),
        JSON.stringify({ step_index: 5, type: "PLANNER_RESPONSE", status: "DONE", content: "הבדיקה עברה." }),
      ].join("\\n") + "\\n");
    }
    if (pcm.includes(99)) process.exit(0);
  });
});
process.stdout.write("? for shortcuts");
`;

const setup = Effect.fn("test.antigravityLive.setup")(function* (onboarded = true) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-live-" });
  const profileDirectory = path.join(root, "profile");
  const data = path.join(profileDirectory, "antigravity-acp");
  const userHome = path.join(root, "home");
  yield* fs.makeDirectory(path.join(data, "cache"), { recursive: true });
  yield* fs.makeDirectory(path.join(userHome, ".gemini"), { recursive: true });
  yield* fs.writeFileString(path.join(userHome, ".gitconfig"), "[user]");
  yield* fs.writeFileString(path.join(profileDirectory, "GEMINI.md"), "rules");
  if (onboarded) {
    yield* fs.writeFileString(
      path.join(data, "cache", "onboarding.json"),
      '{"onboardingComplete":true}',
    );
  }
  const command = path.join(root, "agy");
  yield* fs.writeFileString(command, FAKE_AGY);
  yield* fs.chmod(command, 0o755);
  const start = yield* loadAntigravityLive({
    profileDirectory,
    userHome,
    prepareSpawn: () => Effect.succeed({ command, env: {} }),
    withProcess: (_stop, task) => task,
  });
  return {
    fs,
    path,
    profileDirectory,
    launch: fs
      .readFileString(path.join(data, "launch.json"))
      .pipe(Effect.map((text) => JSON.parse(text) as { pid: number; args: string[] })),
    launched: fs.exists(path.join(data, "launch.json")),
    start: (
      runtimeMode: "auto" | "approval-required" = "auto",
      hooks?: {
        readonly adoptHandoff?: (handoff: ProviderAdapterVoiceHandoff) => Effect.Effect<boolean>;
        readonly persistTranscript?: (segment: {
          readonly id: string;
          readonly role: "user" | "assistant";
          readonly text: string;
        }) => Effect.Effect<void>;
        readonly turnEmitter?: AcpVoiceTurnEmitter;
      },
    ) =>
      start({
        sessionId: "session-1",
        cwd: root,
        turnEmitter: hooks?.turnEmitter,
        call: {
          providerThread: undefined as never,
          callId: "call-1",
          runtimePolicy: ProviderAdapterRuntimePolicy.make({
            runtimeMode,
            interactionMode: "default",
            cwd: root,
          }),
          adoptHandoff: hooks?.adoptHandoff ?? (() => Effect.succeed(false)),
          persistTranscript: hooks?.persistTranscript ?? (() => Effect.void),
        },
      }),
  };
});

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

it.live("carries audio both ways and leaves no process behind", () =>
  Effect.gen(function* () {
    const test = yield* setup();
    const scope = yield* Scope.make();
    const call = yield* test.start().pipe(Scope.provide(scope));
    const { pid, args } = yield* test.launch;
    expect(args).toEqual(expect.arrayContaining(["--conversation", "session-1", "auto"]));

    const heard = yield* Deferred.make<void>();
    const cleared = yield* Deferred.make<void>();
    call.audio!.listen((event) => {
      if (event === "clear") Deferred.doneUnsafe(cleared, Effect.void);
      else if (event.includes(7)) Deferred.doneUnsafe(heard, Effect.void);
    });
    call.audio!.capture(speech(7));
    yield* Deferred.await(heard);
    yield* Deferred.await(cleared);

    expect(isRunning(pid)).toBe(true);
    yield* Scope.close(scope, Exit.void);
    expect(isRunning(pid)).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("ends the call when agy hangs up", () =>
  Effect.gen(function* () {
    const test = yield* setup();
    const call = yield* test.start();
    call.audio!.capture(speech(99));
    expect(yield* call.awaitTerminal).toBe("closed");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("shares the profile and the user's files with the terminal", () =>
  Effect.gen(function* () {
    const test = yield* setup();
    yield* test.start();
    const home = test.path.join(test.profileDirectory, "t3-live-home");
    expect(yield* test.fs.readFileString(test.path.join(home, ".gitconfig"))).toBe("[user]");
    expect(yield* test.fs.readFileString(test.path.join(home, ".gemini", "GEMINI.md"))).toBe(
      "rules",
    );
    // A second call reuses the same home.
    yield* test.start();
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("does not launch agy when it cannot keep the thread's permissions or consent", () =>
  Effect.gen(function* () {
    const supervised = yield* setup();
    expect(yield* supervised.start("approval-required").pipe(Effect.flip)).toMatchObject({
      reason: "runtime-policy",
    });
    expect(yield* supervised.launched).toBe(false);
    const fresh = yield* setup(false);
    expect(yield* fresh.start().pipe(Effect.flip)).toMatchObject({ reason: "unavailable" });
    expect(yield* fresh.launched).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "streams live tool work during a call and flushes voice_chats on exit without duplicating adopted turns",
  () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const adopted: Array<string> = [];
      const emitted: Array<AcpSubagentTranscriptEntry> = [];
      const finished: Array<"completed" | "interrupted"> = [];
      const persisted: Array<{ role: string; text: string }> = [];
      const sawRunningTool = yield* Deferred.make<void>();
      const sawFinishedTurn = yield* Deferred.make<void>();

      const turnEmitter: AcpVoiceTurnEmitter = {
        deriveTurnId: (id) => ProviderTurnId.make(id),
        emitEntry: ({ entry }) =>
          Effect.sync(() => {
            emitted.push(entry);
            if (entry.kind === "tool" && entry.toolCall.status === "inProgress") {
              Deferred.doneUnsafe(sawRunningTool, Effect.void);
            }
          }),
        finishTurn: ({ status }) =>
          Effect.sync(() => {
            finished.push(status);
            Deferred.doneUnsafe(sawFinishedTurn, Effect.void);
          }),
      };

      const scope = yield* Scope.make();
      const call = yield* test
        .start("auto", {
          adoptHandoff: (handoff) =>
            Effect.gen(function* () {
              adopted.push(handoff.text);
              yield* handoff
                .register({
                  providerTurnOrdinal: 1,
                } as unknown as ProviderAdapterTurnInput)
                .pipe(Effect.orDie);
              return true;
            }),
          persistTranscript: (segment) =>
            Effect.sync(() => {
              persisted.push({ role: segment.role, text: segment.text });
            }),
          turnEmitter,
        })
        .pipe(Scope.provide(scope));

      // Trigger a running tool in transcript.jsonl and verify it streams BEFORE the call ends.
      call.audio!.capture(speech(55));
      yield* Deferred.await(sawRunningTool).pipe(Effect.timeout("5 seconds"));
      expect(adopted).toEqual(["תריץ בדיקה"]);
      expect(emitted.some((e) => e.kind === "tool" && e.toolCall.status === "inProgress")).toBe(
        true,
      );

      // Complete the tool and turn while the call is still open.
      call.audio!.capture(speech(56));
      yield* Deferred.await(sawFinishedTurn).pipe(Effect.timeout("5 seconds"));
      expect(emitted.some((e) => e.kind === "tool" && e.toolCall.status === "completed")).toBe(
        true,
      );
      expect(emitted.some((e) => e.kind === "assistant_message" && e.text === "הבדיקה עברה.")).toBe(
        true,
      );
      expect(finished).toEqual(["completed"]);

      // Closing the scope stops agy, which writes voice_chats; the finalizer flushes spoken lines
      // while skipping "תריץ בדיקה." because that user turn was already adopted.
      yield* Scope.close(scope, Exit.void);
      expect(persisted).toEqual([
        { role: "assistant", text: "מריץ את הבדיקה עכשיו." },
        { role: "user", text: "תודה רבה" },
        { role: "assistant", text: "בשמחה!" },
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
