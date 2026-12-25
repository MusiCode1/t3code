import { describe, expect, it } from "vite-plus/test";
import { newSpeaker, readSpeaker, type SpeakerEvent } from "./audioProtocol.ts";
import { agyOnboardingComplete, agyTerminalMode } from "./launch.ts";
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
