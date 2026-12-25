import { describe, expect, it } from "vite-plus/test";
import { makeSpeakerReader } from "./audioProtocol.ts";
import { agyOnboardingComplete, agyTerminalMode } from "./launch.ts";
import { makeMicrophoneBuffer, MICROPHONE_FRAME_BYTES } from "./microphoneBuffer.ts";
import { makeVoiceCommand } from "./voiceCommand.ts";

const frame = (tag: string, payload: number[]) => {
  const header = Buffer.alloc(5);
  header.write(tag, 0, "latin1");
  header.writeUInt32LE(payload.length, 1);
  return Buffer.concat([header, Buffer.from(payload)]);
};

describe("speaker connection", () => {
  const stream = Buffer.concat([
    Buffer.from("JETSKI-AUDIO/1 speaker rate=24000\n"),
    frame("A", [1, 2, 3, 4]),
    frame("C", []),
    frame("A", [5, 6]),
  ]);
  const expected = ["accepted", Uint8Array.of(1, 2, 3, 4), "clear", Uint8Array.of(5, 6)];

  it("reads the same events however the bytes are split", () => {
    expect(makeSpeakerReader()(stream)).toEqual(expected);
    const read = makeSpeakerReader();
    expect([...stream].flatMap((byte) => read(Uint8Array.of(byte)))).toEqual(expected);
  });

  it("rejects other clients and unknown frames", () => {
    expect(makeSpeakerReader()(Buffer.from("GET / HTTP/1.1\r\n"))).toBeUndefined();
    expect(makeSpeakerReader()(Buffer.from("JETSKI-AUDIO/2 speaker rate=24000\n"))).toBeUndefined();
    const read = makeSpeakerReader();
    read(Buffer.from("JETSKI-AUDIO/1 speaker rate=24000\n"));
    expect(read(frame("X", [1]))).toBeUndefined();
    expect(read(frame("A", [1, 2]))).toBeUndefined();
  });
});

describe("microphone buffer", () => {
  const silence = new Uint8Array(MICROPHONE_FRAME_BYTES);
  const tone = (value: number) => new Uint8Array(MICROPHONE_FRAME_BYTES).fill(value);

  it("sends silence until enough audio arrived, then plays it in order", () => {
    const buffer = makeMicrophoneBuffer();
    expect(buffer.next()).toEqual(silence);
    buffer.push(tone(1));
    expect(buffer.next()).toEqual(silence);
    buffer.push(tone(2));
    expect([buffer.next(), buffer.next(), buffer.next()]).toEqual([tone(1), tone(2), silence]);
  });

  it("keeps only recent whole samples after a network stall", () => {
    const buffer = makeMicrophoneBuffer();
    for (let index = 0; index < 100; index++) buffer.push(tone(index));
    expect(buffer.next()).toEqual(tone(75));
  });
});

describe("voice command", () => {
  it("presses Enter only after agy echoed the command", () => {
    const command = makeVoiceCommand();
    expect(command.read("\u001b[2Jloading")).toBeUndefined();
    expect(command.read("? for short")).toBeUndefined();
    expect(command.read("cuts")).toEqual({ write: "/voice live" });
    expect(command.read("Run this command? > 1. Yes, run command")).toBeUndefined();
    expect(command.read("\u001b[1m/voice\u001b[0m\r\n  Navigate")).toBeUndefined();
    expect(command.read("\t live")).toEqual({ write: "\r" });
  });

  it("types again when the session was still loading", () => {
    const command = makeVoiceCommand();
    command.read("? for shortcuts");
    expect(command.retry()).toBeUndefined();
    command.read("/voice live");
    expect(command.read("Live mode isn't available in this session.")).toBe("wait");
    expect(command.retry()).toEqual({ write: "/voice live" });
    expect(command.read("/voice live")).toEqual({ write: "\r" });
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
