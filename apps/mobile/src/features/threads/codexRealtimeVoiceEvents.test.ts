import { expect, it } from "vite-plus/test";
import {
  parseVoiceCaption,
  updateVoiceCaptions,
  type VoiceCaption,
} from "./codexRealtimeVoiceEvents";

it("reports bounded event types and frame shapes without conversation content", () => {
  const shapes: string[] = [];
  const observeShape = (shape: string) => shapes.push(shape);
  parseVoiceCaption(
    JSON.stringify({
      type: "turn.done",
      turn: { role: "assistant", id: "synthetic-id", transcript: "synthetic content" },
    }),
    observeShape,
  );
  parseVoiceCaption(
    JSON.stringify({
      type: "Delegation:✨/Start_" + "A".repeat(100),
      delta: "synthetic arguments",
      item: { text: "synthetic.txt" },
    }),
    observeShape,
  );
  expect(shapes.map((shape) => JSON.parse(shape))).toEqual([
    {
      type: "turn.done",
      role: "assistant",
      itemText: false,
      turnTranscript: true,
      turnId: true,
      delta: false,
    },
    {
      type: "other",
      rawType: "delegation/start_" + "a".repeat(77),
      role: "none",
      itemText: true,
      turnTranscript: false,
      turnId: false,
      delta: true,
    },
  ]);
});

it("assembles overlapping captions independently and replaces each partial with the final text", () => {
  let captions: ReadonlyArray<VoiceCaption> = [];
  const frames = [
    { type: "input_transcript.added", item: { text: "בדוק " } },
    { type: "output_transcript.added", item: { text: "Checking " } },
    { type: "input_transcript.added", item: { text: "README.md" } },
    { type: "turn.done", turn: { id: "mic", role: "user", transcript: "בדוק README.md." } },
    { type: "turn.done", turn: { id: "audio", role: "assistant", transcript: "Checking now." } },
    { type: "turn.done", turn: { id: "mic", role: "user", transcript: "בדוק README.md." } },
  ];
  for (const [sequence, frame] of frames.entries()) {
    const event = parseVoiceCaption(JSON.stringify(frame));
    if (event === undefined) throw new Error("Missing transcript event");
    captions = updateVoiceCaptions(captions, event, sequence);
  }

  expect(captions).toEqual([
    { id: "turn:user:mic", role: "user", text: "בדוק README.md.", final: true },
    { id: "turn:assistant:audio", role: "assistant", text: "Checking now.", final: true },
  ]);
});

it("ignores malformed and unrelated events", () => {
  expect(parseVoiceCaption("{")).toBeUndefined();
  expect(
    parseVoiceCaption('{"type":"delegation.created","item":{"text":"hello"}}'),
  ).toBeUndefined();
  expect(
    parseVoiceCaption('{"type":"turn.done","turn":{"role":"tool","transcript":"hello"}}'),
  ).toBeUndefined();
});
