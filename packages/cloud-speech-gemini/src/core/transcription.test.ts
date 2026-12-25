import { expect, it } from "vite-plus/test";

import { isRejectedKey, transcriptionBody, transcriptText } from "./transcription.ts";

it("requests a supported locale and leaves other languages to detection", () => {
  const codes = (language: string) =>
    transcriptionBody({ audioBase64: "AA==", format: "wav", language, vocabulary: [] })
      .generation_config.transcription_config.language_codes;
  expect(codes("he")).toEqual(["he-IL"]);
  expect(codes("auto")).toEqual([]);
  expect(codes("ur")).toEqual([]);
});

it("reads only finished model output", () => {
  const output = { type: "model_output", content: [{ type: "text", text: "שלום " }] };
  expect(
    transcriptText({
      status: "completed",
      steps: [{ type: "thought", content: [{ type: "text", text: "no" }] }, output, output],
    }),
  ).toBe("שלום שלום ");
  expect(transcriptText({ status: "completed" })).toBe("");
  expect(transcriptText({ status: "failed", steps: [output] })).toBeNull();
});

it("recognizes Gemini's invalid key response", () => {
  expect(isRejectedKey(400, '{"reason":"API_KEY_INVALID"}')).toBe(true);
  expect(isRejectedKey(400, '{"status":"INVALID_ARGUMENT"}')).toBe(false);
});
