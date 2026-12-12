import { CloudTtsText } from "@t3tools/contracts";
import { toSpeakable } from "@t3tools/voice-kit/speakable";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { createReadAloudTextProcessor } from "./readAloudText";

const labels = {
  codeBlock: "Code block",
  codeBlockWithLang: (lang: string) => `Code block in ${lang}`,
  image: "Image",
  link: "Link",
};

function setup() {
  const processor = createReadAloudTextProcessor({ locale: "en", labels });
  return {
    processor,
    update(text: string, completed = false, itemId = "answer") {
      return processor.update({ itemId, text, completed });
    },
    segments(text: string, completed = false, itemId = "answer") {
      const result = processor.update({ itemId, text, completed });
      if (result.kind !== "segments") throw new Error("Expected read-aloud segments");
      return result.segments;
    },
  };
}

describe("read-aloud text processing", () => {
  it("uses the known raw prefix to emit only new content after replay and completion", () => {
    const { segments } = setup();
    expect(segments("The first sentence")).toEqual([]);
    const [first] = segments("The first sentence.");
    expect(first?.text).toBe("The first sentence.");
    expect(segments("The first sentence.")).toEqual([]);

    const replay = "The first sentence. A second sentence arrived. A final fragment";
    const [second] = segments(replay);
    expect(second?.text).toBe("A second sentence arrived.");
    expect(second?.range.start).toBe(first?.range.end);
    expect(second?.id).not.toBe(first?.id);
    expect(second?.order).toEqual({ seq: first?.order.seq, segmentIndex: 1 });
    expect(segments(replay)).toEqual([]);
    expect(segments(replay, true).map((segment) => segment.text)).toEqual(["A final fragment"]);
    expect(segments(replay, true)).toEqual([]);
  });

  it.each(["A replacement sentence.", "The first"] as const)(
    "cancels the item on a non-prefix snapshot %s and keeps it cancelled",
    (replacement) => {
      const { segments, update, processor } = setup();
      expect(segments("The first sentence.")).toHaveLength(1);
      expect(update(replacement)).toEqual({ kind: "cancel-item", itemId: "answer" });
      expect(segments("The first sentence. Late continuation.", true)).toEqual([]);
      expect(segments("Another answer.", true, "other")).toHaveLength(1);
      processor.forgetItem("answer");
      expect(segments(replacement, true)).toHaveLength(1);
      processor.clear();
      expect(segments(replacement, true)).toHaveLength(1);
    },
  );

  it("holds an indented code fence through the newline after its closing fence", () => {
    const { segments } = setup();
    const prefix = "A complete sentence.\n";
    expect(segments(prefix + "  ``").map((segment) => segment.text)).toEqual([
      "A complete sentence.",
    ]);
    const fence = prefix + "  ```ts\nsecret();\n";
    expect(segments(fence)).toEqual([]);
    expect(segments(fence + "  ```")).toEqual([]);
    const closedFence = fence + "  ```\nThe explanation continues";
    expect(segments(closedFence).map((segment) => segment.text)).toEqual(["Code block in ts"]);
    expect(segments(closedFence, true).map((segment) => segment.text)).toEqual([
      "The explanation continues",
    ]);
  });

  it("preserves Markdown across split delimiters and flushes once after filtering", () => {
    const { segments } = setup();
    const prefix = "One finished sentence. ";
    expect(segments(prefix + "See [the guide").map((segment) => segment.text)).toEqual([]);
    expect(segments(prefix + "See [the guide]")).toEqual([]);
    const reply = prefix + "See [the guide](https://example.test/a.b).";
    expect(
      segments(reply, true)
        .map((segment) => segment.text)
        .join(" "),
    ).toBe("One finished sentence. See the guide.");
    expect(segments(reply, true)).toEqual([]);
    expect(segments("> ", true, "empty")).toEqual([]);
  });

  it.each(["", "."])("preserves an oversized word with emoji and suffix %j", (suffix) => {
    const { segments } = setup();
    const word = "a".repeat(4_999) + "😀b";
    const reply = word + suffix;
    const chunks = segments(reply, true).map((segment) => segment.text);
    expect(chunks.map((chunk) => Array.from(chunk).length)).toEqual([5_000, 1 + suffix.length]);
    expect(chunks.every(Schema.is(CloudTtsText))).toBe(true);
    expect(chunks.join("")).toBe(toSpeakable(reply, labels));
  });

  it("prefers a word boundary and preserves the separator when splitting for the schema", () => {
    const { segments } = setup();
    const first = "a".repeat(4_998);
    const reply = first + " 😀word";
    const chunks = segments(reply, true).map((segment) => segment.text);
    expect(chunks).toEqual([first + " ", "😀word"]);
    expect(chunks.every(Schema.is(CloudTtsText))).toBe(true);
    expect(chunks.join("")).toBe(reply);
  });
});
