import { expect, it } from "vite-plus/test";
import {
  parseVoiceCaption,
  updateVoiceCaptions,
  type VoiceCaption,
} from "./codexRealtimeVoiceEvents";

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
