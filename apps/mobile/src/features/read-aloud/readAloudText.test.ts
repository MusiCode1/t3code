import { CloudTtsText } from "@t3tools/contracts/cloudTts";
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
  it("emits a stable Hebrew phrase before the rest of the sentence arrives", () => {
    const { segments } = setup();
    const prefix = "בשלב הראשון נבדוק שחלון ההקראה נפתח במצב הנכון,";
    expect(segments(prefix)).toEqual([]);
    const staged = prefix + " ונמ";
    expect(segments(staged).map(({ text }) => text)).toEqual([prefix]);
    expect(segments(staged)).toEqual([]);
    expect(segments(staged + "שיך לבדיקת הניגון.", true).map(({ text }) => text)).toEqual([
      "ונמשיך לבדיקת הניגון.",
    ]);
  });

  it("uses a safe word boundary when the opening clause has no pause", () => {
    const { segments } = setup();
    const prefix =
      "בשיחה הארוכה הזאת אפשר למדוד באופן עקבי מתי הנגן מקבל מספיק שמע כדי להתחיל להקריא";
    const early = segments(prefix + " ול");
    expect(early).toHaveLength(1);
    const complete = prefix + " ולנגן את המשך התשובה.";
    expect([...early, ...segments(complete, true)].map(({ text }) => text).join(" ")).toBe(
      complete,
    );
  });

  it("uses the known raw prefix to emit only new content after replay and completion", () => {
    const { segments } = setup();
    expect(segments("The very first complete sentence")).toEqual([]);
    expect(segments("The very first complete sentence.")).toEqual([]);
    const [first] = segments("The very first complete sentence. More");
    expect(first?.text).toBe("The very first complete sentence.");
    expect(segments("The very first complete sentence. More")).toEqual([]);

    const replay =
      "The very first complete sentence. More of the second sentence arrived. A final fragment";
    const [second] = segments(replay);
    expect(second?.text).toBe("More of the second sentence arrived.");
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
      expect(segments("The very first complete sentence.", true)).toHaveLength(1);
      expect(update(replacement)).toEqual({ kind: "cancel-item", itemId: "answer" });
      expect(segments("The very first complete sentence. Late continuation.", true)).toEqual([]);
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

  it.each([
    "המחיר 3.14 שקלים. זה משפט נוסף ללא סיום",
    "בשלב הראשון נבדוק שחלון ההקראה נפתח במצב הנכון, ואז נמשיך עם שָׁלוֹם ו־3.14 שקלים.",
    "בשלב הראשון נבדוק שחלון ההקראה נפתח *במצב הנכון, ואחר כך נסיים* עם [קישור](https://example.test/a.b).",
    "A real sentence ends here. Another sentence follows! A tail",
    "Dr. Smith visits https://example.test/a.b. שלום 😀 וסוף",
    "שלום בעברית. עוד משפט בעברית! זנב ללא פיסוק",
    "An introductory sentence ends here. See [the full guide](https://example.test/a.b). A tail",
    "An introductory sentence ends here. A **strong multiword phrase**. A tail",
    "An introductory sentence ends here.\n```ts\nsecret();\n```\nA final tail",
  ])("preserves text and ranges under every two-part and character split: %s", (reply) => {
    const partitions = [
      Array.from({ length: reply.length }, (_, index) => reply.slice(0, index + 1)),
      ...Array.from({ length: reply.length + 1 }, (_, index) => [reply.slice(0, index), reply]),
    ];
    for (const prefixes of partitions) {
      const { segments } = setup();
      const emitted = prefixes.flatMap((prefix) => segments(prefix));
      emitted.push(...segments(reply, true));
      expect(
        emitted
          .map((segment) => segment.text)
          .join(" ")
          .replace(/\s+/g, " "),
      ).toBe(toSpeakable(reply, labels).replace(/\s+/g, " ").trim());
      expect(new Set(emitted.map((segment) => segment.id)).size).toBe(emitted.length);
      let offset = 0;
      for (const segment of emitted) {
        expect(segment.range).toEqual({ start: offset, end: offset + segment.text.length });
        offset = segment.range.end;
      }
      expect(segments(reply, true)).toEqual([]);
    }
  });

  it("keeps the decimal tail until continuation proves a boundary and flushes once", () => {
    const { segments } = setup();
    expect(segments("המחיר 3.")).toEqual([]);
    expect(segments("המחיר 3.14 שקלים.")).toEqual([]);
    const reply = "המחיר 3.14 שקלים.\nמשפט נוסף ללא פיסוק";
    const emitted = [...segments(reply)];
    emitted.push(...segments(reply, true));
    expect(emitted.map((segment) => segment.text).join(" ")).toBe(
      "המחיר 3.14 שקלים. משפט נוסף ללא פיסוק",
    );
    expect(segments(reply, true)).toEqual([]);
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
