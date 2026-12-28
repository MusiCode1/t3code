import type { ProviderTurnId } from "@t3tools/contracts/baseSchemas";
import type { AcpSubagentTranscriptEntry } from "@t3tools/provider-acp/server/adapter";
import type { AcpVoiceTurnEmitter } from "@t3tools/provider-acp/server/realtimeVoice";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import { transcriptToSubagentEntries } from "../../../provider/acp/AntigravityChildWork.ts";
import {
  countVoiceChats,
  maxTranscriptStepIndex,
  splitVoiceHandoffTurns,
  voiceChatSegments,
} from "../core/liveTranscript.ts";

const POLL_INTERVAL = "250 millis";

interface AdoptedTurn {
  readonly turnInput: ProviderAdapter.ProviderAdapterTurnInput;
  readonly providerTurnId: ProviderTurnId;
  readonly itemOrdinals: Map<string, number>;
  readonly itemStartedAt: Map<string, DateTime.Utc>;
  readonly entryFingerprints: Map<string, string>;
  nextOrdinalOffset: number;
  finished: boolean;
}

function entryFingerprint(entry: AcpSubagentTranscriptEntry): string {
  switch (entry.kind) {
    case "reasoning":
      return `reasoning:${entry.status}:${entry.title ?? ""}:${entry.text}`;
    case "assistant_message":
      return `assistant:${entry.text}`;
    case "user_message":
      return `user:${entry.text}`;
    case "error":
      return `error:${entry.message}`;
    case "tool":
      return `tool:${entry.projectedStatus ?? entry.toolCall.status ?? ""}:${entry.toolCall.title ?? ""}:${JSON.stringify(entry.toolCall.data)}`;
  }
}

function parseTimestamp(value: string | undefined, fallback: DateTime.Utc): DateTime.Utc {
  if (value === undefined) return fallback;
  return Option.getOrElse(DateTime.make(value), () => fallback);
}

/**
 * Watches `transcript.jsonl` during a live call so delegated work appears as it runs, and
 * flushes spoken lines from `voice_chats/<sessionId>.json` when the call ends.
 * Acquire this before `startLiveTerminal` so its finalizer runs after `agy` exits and flushes.
 */
export const startLiveTranscript = Effect.fn("antigravityLive.startLiveTranscript")(
  function* (input: {
    readonly profileDirectory: string;
    readonly sessionId: string;
    readonly call: Parameters<ProviderAdapter.ProviderAdapterRealtimeVoice["start"]>[0];
    readonly turnEmitter?: AcpVoiceTurnEmitter | undefined;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dataRoot = path.join(input.profileDirectory, "antigravity-acp");
    const transcriptPath = path.join(
      dataRoot,
      "brain",
      input.sessionId,
      ".system_generated",
      "logs",
      "transcript.jsonl",
    );
    const voiceChatPath = path.join(dataRoot, "voice_chats", `${input.sessionId}.json`);

    const readOptional = (filePath: string) =>
      fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));

    const baselineStepIndex = maxTranscriptStepIndex(yield* readOptional(transcriptPath));
    const priorChatCount = countVoiceChats(yield* readOptional(voiceChatPath));

    const syncLock = yield* Semaphore.make(1);
    const adoptedTurns = new Map<number, AdoptedTurn>();
    const adoptedUserTexts: Array<string> = [];
    const persistedSegments = new Set<string>();
    let lastTranscriptKey = "";
    let lastVoiceChatKey = "";
    let closed = false;

    const statKey = (filePath: string) =>
      fs.stat(filePath).pipe(
        Effect.map(
          (info) =>
            `${String(info.size)}:${Option.match(info.mtime, { onNone: () => 0, onSome: (mtime) => mtime.getTime() })}`,
        ),
        Effect.orElseSucceed(() => ""),
      );

    const projectTurnBody = Effect.fnUntraced(function* (
      turn: ReturnType<typeof splitVoiceHandoffTurns>[number],
      adopted: AdoptedTurn,
      finalize: boolean,
    ) {
      const emitter = input.turnEmitter;
      if (emitter === undefined) return;
      const entries = transcriptToSubagentEntries(turn.bodyJsonl, {
        prompt: "",
        finalize: finalize || turn.status !== "running",
      });
      const now = yield* DateTime.now;
      for (const entry of entries) {
        if (entry.kind === "user_message") continue;
        const fp = entryFingerprint(entry);
        if (adopted.entryFingerprints.get(entry.itemId) === fp) continue;
        adopted.entryFingerprints.set(entry.itemId, fp);
        let ordinal = adopted.itemOrdinals.get(entry.itemId);
        if (ordinal === undefined) {
          ordinal = adopted.turnInput.providerTurnOrdinal * 100 + adopted.nextOrdinalOffset++;
          adopted.itemOrdinals.set(entry.itemId, ordinal);
        }
        let startedAt = adopted.itemStartedAt.get(entry.itemId);
        if (startedAt === undefined) {
          startedAt = entry.createdAt ?? now;
          adopted.itemStartedAt.set(entry.itemId, startedAt);
        }
        yield* emitter.emitEntry({
          turnInput: adopted.turnInput,
          providerTurnId: adopted.providerTurnId,
          nativeItemId: `agy-voice:${input.call.callId}:turn:${turn.stepIndex}:${entry.itemId}`,
          entry,
          ordinal,
          startedAt,
        });
      }
      if (!adopted.finished && turn.status !== "running") {
        adopted.finished = true;
        yield* emitter.finishTurn({
          turnInput: adopted.turnInput,
          providerTurnId: adopted.providerTurnId,
          status: turn.status,
        });
      }
    });

    const sync = Effect.fn("antigravityLive.syncTranscript")(function* (finalize: boolean) {
      if (finalize) closed = true;
      const transcriptKey = yield* statKey(transcriptPath);
      if (finalize || (transcriptKey !== "" && transcriptKey !== lastTranscriptKey)) {
        lastTranscriptKey = transcriptKey;
        const jsonl = yield* readOptional(transcriptPath);
        if (jsonl.length > 0 && input.turnEmitter !== undefined) {
          const turns = splitVoiceHandoffTurns(jsonl, baselineStepIndex, finalize);
          const now = yield* DateTime.now;
          for (const turn of turns) {
            let adopted = adoptedTurns.get(turn.stepIndex);
            if (adopted === undefined) {
              if (finalize || closed) continue;
              // Settle any earlier open handoff turn before asking the orchestrator to adopt the next.
              for (const prior of adoptedTurns.values()) {
                if (!prior.finished) {
                  prior.finished = true;
                  yield* input.turnEmitter.finishTurn({
                    turnInput: prior.turnInput,
                    providerTurnId: prior.providerTurnId,
                    status: "completed",
                  });
                }
              }
              const nativeTurnId = `agy-voice:${input.call.callId}:step:${turn.stepIndex}`;
              const nativeItemId = `agy-voice:${input.call.callId}:user:${turn.stepIndex}`;
              let registered: ProviderAdapter.ProviderAdapterTurnInput | undefined;
              const ok = yield* input.call.adoptHandoff({
                nativeTurnId,
                nativeItemId,
                text: turn.userText,
                startedAt: parseTimestamp(turn.startedAt, now),
                isCurrent: () => !closed,
                register: (turnInput) =>
                  Effect.sync(() => {
                    registered = turnInput;
                  }),
              });
              if (!ok || registered === undefined) continue;
              adopted = {
                turnInput: registered,
                providerTurnId: input.turnEmitter.deriveTurnId(nativeTurnId),
                itemOrdinals: new Map(),
                itemStartedAt: new Map(),
                entryFingerprints: new Map(),
                nextOrdinalOffset: 1,
                finished: false,
              };
              adoptedTurns.set(turn.stepIndex, adopted);
              adoptedUserTexts.push(turn.userText);
            }
            yield* projectTurnBody(turn, adopted, finalize);
          }
          if (finalize) {
            for (const adopted of adoptedTurns.values()) {
              if (!adopted.finished) {
                adopted.finished = true;
                yield* input.turnEmitter.finishTurn({
                  turnInput: adopted.turnInput,
                  providerTurnId: adopted.providerTurnId,
                  status: "completed",
                });
              }
            }
          }
        }
      }

      const voiceChatKey = yield* statKey(voiceChatPath);
      if (finalize || (voiceChatKey !== "" && voiceChatKey !== lastVoiceChatKey)) {
        lastVoiceChatKey = voiceChatKey;
        const raw = yield* readOptional(voiceChatPath);
        if (raw.length > 0) {
          const segments = voiceChatSegments({
            raw,
            priorChatCount,
            adoptedUserTexts,
          });
          for (const segment of segments) {
            if (persistedSegments.has(segment.id)) continue;
            persistedSegments.add(segment.id);
            yield* input.call.persistTranscript(segment);
          }
        }
      }
    });

    const runSync = (finalize: boolean) => syncLock.withPermit(sync(finalize)).pipe(Effect.ignore);

    // Added before the polling fiber and terminal: runs last on teardown, after agy flushes files.
    yield* Effect.addFinalizer(() => runSync(true));

    yield* runSync(false).pipe(Effect.repeat(Schedule.spaced(POLL_INTERVAL)), Effect.forkScoped);
  },
);
