import { describe, expect, it } from "vite-plus/test";
import { newSpeaker, readSpeaker, type SpeakerEvent } from "./audioProtocol.ts";
import { agyOnboardingComplete, agyTerminalMode } from "./launch.ts";
import {
  countVoiceChats,
  extractHandoffUserText,
  maxTranscriptStepIndex,
  splitVoiceHandoffTurns,
  voiceChatSegments,
} from "./liveTranscript.ts";
import {
  emptyMicrophone,
  MICROPHONE_FRAME_BYTES,
  type MicrophoneBuffer,
  nextMicrophoneFrame,
  pushMicrophone,
} from "./microphoneBuffer.ts";
import { newVoiceCommand, readTerminal, retryVoiceCommand } from "./voiceCommand.ts";

const frame = (tag: string, payload: number[]) => {
  const header = Buffer.alloc(5);
  header.write(tag, 0, "latin1");
  header.writeUInt32LE(payload.length, 1);
  return Buffer.concat([header, Buffer.from(payload)]);
};

const readAll = (chunks: ReadonlyArray<Uint8Array>) => {
  let state = newSpeaker;
  const events: SpeakerEvent[] = [];
  for (const chunk of chunks) {
    const next = readSpeaker(state, chunk);
    state = next.state;
    events.push(...next.events);
  }
  return { phase: state.phase, events };
};

describe("speaker connection", () => {
  const hello = Buffer.from("JETSKI-AUDIO/1 speaker rate=24000\n");
  const stream = Buffer.concat([
    hello,
    frame("A", [1, 2, 3, 4]),
    frame("C", []),
    frame("A", [5, 6]),
  ]);
  const events = ["accepted", Uint8Array.of(1, 2, 3, 4), "clear", Uint8Array.of(5, 6)];

  it("reads the same events however the bytes are split", () => {
    expect(readAll([stream])).toEqual({ phase: "frames", events });
    expect(readAll([...stream].map((byte) => Uint8Array.of(byte)))).toEqual({
      phase: "frames",
      events,
    });
  });

  it("rejects other clients and unknown frames", () => {
    expect(readAll([Buffer.from("GET / HTTP/1.1\r\n")]).phase).toBe("invalid");
    expect(readAll([Buffer.from("JETSKI-AUDIO/2 speaker rate=24000\n")]).phase).toBe("invalid");
    expect(readAll([hello, frame("X", [1]), frame("A", [1, 2])])).toEqual({
      phase: "invalid",
      events: ["accepted"],
    });
  });
});

describe("microphone buffer", () => {
  const silence = new Uint8Array(MICROPHONE_FRAME_BYTES);
  const tone = (value: number) => new Uint8Array(MICROPHONE_FRAME_BYTES).fill(value);
  const drain = (start: MicrophoneBuffer, count: number) => {
    let buffer = start;
    return Array.from({ length: count }, () => {
      const next = nextMicrophoneFrame(buffer);
      buffer = next.buffer;
      return next.frame;
    });
  };

  it("sends silence until enough audio arrived, then plays it in order", () => {
    expect(drain(emptyMicrophone, 1)).toEqual([silence]);
    const one = pushMicrophone(emptyMicrophone, tone(1));
    expect(drain(one, 1)).toEqual([silence]);
    expect(drain(pushMicrophone(one, tone(2)), 3)).toEqual([tone(1), tone(2), silence]);
  });

  it("keeps only recent whole samples after a network stall", () => {
    let buffer = emptyMicrophone;
    for (let index = 0; index < 100; index++) buffer = pushMicrophone(buffer, tone(index));
    expect(drain(buffer, 1)).toEqual([tone(75)]);
  });
});

describe("voice command", () => {
  const run = (...output: string[]) => {
    let command = newVoiceCommand;
    const writes = output.map((data) => {
      const step = readTerminal(command, data);
      command = step.command;
      return step.write;
    });
    return { command, writes };
  };

  it("presses Enter only after agy echoed the command", () => {
    expect(
      run(
        "\u001b[2Jloading",
        "? for short",
        "cuts",
        "Run this command? > 1. Yes, run command",
        "\u001b[1m/voice\u001b[0m\r\n  Navigate",
        "\t live",
      ).writes,
    ).toEqual([undefined, undefined, "/voice live", undefined, undefined, "\r"]);
  });

  it("types again when the session was still loading", () => {
    const typed = run("? for shortcuts", "/voice live").command;
    expect(retryVoiceCommand(typed).write).toBeUndefined();
    const refused = readTerminal(typed, "Live mode isn't available in this session.");
    expect(refused).toMatchObject({ command: { phase: "waiting" } });
    const retried = retryVoiceCommand(refused.command);
    expect(retried.write).toBe("/voice live");
    expect(readTerminal(retried.command, "/voice live").write).toBe("\r");
  });
});

describe("launch", () => {
  it("never starts agy with more permission than the thread grants", () => {
    const mode = (
      runtimeMode: Parameters<typeof agyTerminalMode>[0]["runtimeMode"],
      interactionMode: "default" | "plan" = "default",
    ) => agyTerminalMode({ runtimeMode, interactionMode });
    expect(mode("full-access")).toBe("auto");
    expect(mode("auto")).toBe("auto");
    expect(mode("auto-accept-edits")).toBe("accept-edits");
    expect(mode("approval-required")).toBeUndefined();
    expect(mode("full-access", "plan")).toBeUndefined();
  });

  it("treats a missing or unreadable onboarding answer as unanswered", () => {
    expect(agyOnboardingComplete('{"onboardingComplete":true}')).toBe(true);
    for (const text of ["", "null", "{", '{"onboardingComplete":false}']) {
      expect(agyOnboardingComplete(text)).toBe(false);
    }
  });
});

describe("liveTranscript", () => {
  it("extracts the latest spoken user line from a talker handoff envelope", () => {
    const content = [
      "<USER_REQUEST>",
      "<voice_instructions>Internal prompt</voice_instructions>",
      "<talker_agent_context>",
      '[2026-12-25T10:49:08-08:00] talker: "שמורה היטב להמשך."',
      '[2026-12-25T10:49:16-08:00] user: "תיצור קובץ בשם שלום.txt ותכתוב בתוכו את המילה בננה."',
      '[2026-12-25T10:49:23-08:00] talker: "כדי ליצור את הקובץ,"',
      "</talker_agent_context>",
      "</USER_REQUEST>",
    ].join("\n");
    expect(extractHandoffUserText(content)).toBe(
      "תיצור קובץ בשם שלום.txt ותכתוב בתוכו את המילה בננה.",
    );
  });

  it("splits new handoff turns after the baseline and tracks tool completion", () => {
    const line = (obj: unknown) => JSON.stringify(obj);
    const before = [
      line({ step_index: 0, type: "USER_INPUT", content: "old turn" }),
      line({ step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", content: "old reply" }),
    ].join("\n");
    const baseline = maxTranscriptStepIndex(before);
    expect(baseline).toBe(1);

    const runningTool = [
      before,
      line({
        step_index: 2,
        type: "USER_INPUT",
        created_at: "2026-12-25T18:49:23Z",
        content:
          '<talker_agent_context>\n[2026-12-25] user: "צור שלום.txt"\n</talker_agent_context>',
      }),
      line({
        step_index: 3,
        type: "PLANNER_RESPONSE",
        status: "DONE",
        tool_calls: [{ name: "run_command", args: { CommandLine: '"ls"' } }],
      }),
    ].join("\n");
    expect(splitVoiceHandoffTurns(runningTool, baseline, false)).toMatchObject([
      { stepIndex: 2, userText: "צור שלום.txt", status: "running" },
    ]);
    expect(splitVoiceHandoffTurns(runningTool, baseline, true)).toMatchObject([
      { stepIndex: 2, status: "interrupted" },
    ]);

    const finished = [
      runningTool,
      line({ step_index: 4, type: "GENERIC", status: "DONE", content: "file1" }),
      line({ step_index: 5, type: "PLANNER_RESPONSE", status: "DONE", content: "נוצר." }),
    ].join("\n");
    expect(splitVoiceHandoffTurns(finished, baseline, false)).toMatchObject([
      { stepIndex: 2, userText: "צור שלום.txt", status: "completed" },
    ]);
  });

  it("merges only new voice_chats, trims interrupted speech, and skips adopted user turns", () => {
    const prior = JSON.stringify({
      chats: [{ lines: [{ role: "ROLE_USER", text: "old call" }] }],
    });
    const priorChatCount = countVoiceChats(prior);
    expect(priorChatCount).toBe(1);

    const after = JSON.stringify({
      chats: [
        { lines: [{ role: "ROLE_USER", text: "old call" }] },
        {
          lines: [
            { role: "ROLE_USER", text: "מה שלומך?" },
            { role: "ROLE_VOICE", text: "מצוין!" },
            { role: "ROLE_USER", text: "צור קובץ שלום.txt." },
            { role: "ROLE_VOICE", text: "כרגע אטפל ביצירת הקובץ.", spokenChars: 10 },
            { role: "ROLE_HANDOFF" },
            { role: "ROLE_VOICE", text: "לא הספקתי לדבר", spokenChars: 0 },
            { role: "ROLE_VOICE", text: "הקובץ נוצר בהצלחה." },
          ],
        },
      ],
    });
    expect(
      voiceChatSegments({
        raw: after,
        priorChatCount,
        adoptedUserTexts: ["צור קובץ שלום.txt"],
      }),
    ).toEqual([
      { id: "chat:1:0", role: "user", text: "מה שלומך?" },
      { id: "chat:1:1", role: "assistant", text: "מצוין!" },
      { id: "chat:1:3", role: "assistant", text: "כרגע אטפל…" },
      { id: "chat:1:6", role: "assistant", text: "הקובץ נוצר בהצלחה." },
    ]);
  });
});
