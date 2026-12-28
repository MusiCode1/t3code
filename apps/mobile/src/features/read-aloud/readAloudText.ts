import { CloudTtsText } from "@t3tools/contracts/cloudTts";
import { readAloudSpeech, spokenWordAt } from "@t3tools/shared/read-aloud";
import { splitIntoSentences } from "@t3tools/voice-kit/sentence-boundary";
import { splitStreamable, toSpeakable, type SpeakableLabels } from "@t3tools/voice-kit/speakable";
import { OrderAllocator, type OrderKey } from "@t3tools/voice-kit/tts-queue";
import * as Schema from "effect/Schema";
// fork(read-aloud-latency) first-phrase-policy
import { firstReadAloudPhrase } from "./readAloudFirstPhrase";

const MAX_CODE_POINTS = 5_000;
const decodeTtsText = Schema.decodeSync(CloudTtsText);

type ReadAloudSnapshot = {
  readonly itemId: string;
  readonly text: string;
  readonly completed: boolean;
};

// fork(voice-controls) export-causal-read-segment
export type ReadAloudSegment = {
  readonly id: string;
  readonly itemId: string;
  readonly order: OrderKey;
  readonly range: { readonly start: number; readonly end: number };
  readonly text: typeof CloudTtsText.Type;
};

export type ReadAloudSelection = {
  readonly markdown: string;
  readonly from: number | null;
  readonly skipCodeBlocks: boolean;
};

type ReadAloudTextUpdate =
  | { readonly kind: "segments"; readonly segments: ReadonlyArray<ReadAloudSegment> }
  | { readonly kind: "cancel-item"; readonly itemId: string };

type ItemText =
  | {
      readonly kind: "active";
      readonly raw: string;
      readonly rawOffset: number;
      readonly remaining: string;
      readonly spokenOffset: number;
      readonly completed: boolean;
    }
  | { readonly kind: "cancelled" };

function splitTtsText(
  text: string,
  maxCodePoints: number,
): ReadonlyArray<typeof CloudTtsText.Type> {
  if (!text.trim()) return [];
  if (text.length <= maxCodePoints) return [decodeTtsText(text)];
  const characters = Array.from(text);
  const chunks: string[] = [];
  let start = 0;
  while (start < characters.length) {
    const limit = Math.min(start + maxCodePoints, characters.length);
    let end = limit;
    if (limit < characters.length) {
      while (end > start && !/\s/.test(characters[end - 1]!)) end--;
      if (end === start) end = limit;
    }
    const chunk = characters.slice(start, end).join("");
    if (chunk.trim()) chunks.push(decodeTtsText(chunk));
    start = end;
  }
  return chunks;
}

function advanceText(
  item: Extract<ItemText, { kind: "active" }>,
  snapshot: ReadAloudSnapshot,
  locale: string,
  labels: SpeakableLabels,
  maxCodePoints: number,
) {
  const rawTail = snapshot.text.slice(item.rawOffset);
  // Preserve Markdown line anchors when the preceding text was drained mid-line.
  const context = item.rawOffset > 0 && snapshot.text[item.rawOffset - 1] !== "\n" ? "x" : "";
  const raw = context + rawTail;
  // An incomplete Markdown delimiter can become syntax when the next character arrives.
  const lookahead = /[\]*~_!]$/.test(raw) ? "[" : "";
  // fork(voice-controls) preserve-unfinished-spoken-token
  let ready = snapshot.completed
    ? raw
    : splitStreamable(raw + lookahead).ready.replace(/(^|\n)[ \t]{1,3}$/, "$1");
  // Keep the unfinished raw token: punctuation can grow into a decimal, and a
  // partial URL must reach toSpeakable together with its protocol and address.
  if (!snapshot.completed) {
    const tokenStart = ready.search(/\S+$/u);
    if (tokenStart !== -1) {
      ready = splitStreamable(ready.slice(0, tokenStart)).ready.replace(/(^|\n)[ \t]{1,3}$/, "$1");
    }
  }
  const speakable =
    item.remaining + toSpeakable(ready, labels, { stream: true }).slice(context.length);
  const { sentences, remaining } = splitIntoSentences(speakable, {
    locale,
    maxChars: Infinity,
  });
  // fork(read-aloud-latency) emit-stable-first-phrase
  const phrase =
    !snapshot.completed && item.spokenOffset === 0 && sentences.length === 0
      ? firstReadAloudPhrase(remaining, ready)
      : 0;
  if (!snapshot.completed && sentences.length === 0 && phrase === 0 && !ready.includes("\n")) {
    return { rawOffset: item.rawOffset, remaining: item.remaining, texts: [] };
  }
  const units = snapshot.completed
    ? [...sentences, remaining.trim()]
    : phrase > 0
      ? [remaining.slice(0, phrase).trim()]
      : sentences;
  return {
    rawOffset: item.rawOffset + Math.max(0, ready.length - context.length),
    remaining: snapshot.completed ? "" : remaining.slice(phrase),
    texts: units.flatMap((text) => splitTtsText(text, maxCodePoints)),
  };
}

export function createReadAloudTextProcessor(options: {
  readonly locale: string;
  readonly labels: SpeakableLabels;
  readonly maxSegmentCodePoints?: number;
}) {
  const items = new Map<string, ItemText>();
  const order = new OrderAllocator();
  const maxCodePoints = options.maxSegmentCodePoints ?? MAX_CODE_POINTS;
  const makeSegments = (
    itemId: string,
    texts: ReadonlyArray<typeof CloudTtsText.Type>,
    offset: number,
  ) =>
    texts.map((text): ReadAloudSegment => {
      const start = offset;
      offset += text.length;
      return {
        id: JSON.stringify([itemId, start, offset]),
        itemId,
        order: order.next(itemId),
        range: { start, end: offset },
        text,
      };
    });
  return {
    update(snapshot: ReadAloudSnapshot): ReadAloudTextUpdate {
      const item = items.get(snapshot.itemId) ?? {
        kind: "active",
        raw: "",
        rawOffset: 0,
        remaining: "",
        spokenOffset: 0,
        completed: false,
      };
      if (item.kind === "cancelled") return { kind: "segments", segments: [] };
      if (!snapshot.text.startsWith(item.raw)) {
        items.set(snapshot.itemId, { kind: "cancelled" });
        return { kind: "cancel-item", itemId: snapshot.itemId };
      }
      if (item.completed || (snapshot.text === item.raw && !snapshot.completed)) {
        return { kind: "segments", segments: [] };
      }

      const next = advanceText(item, snapshot, options.locale, options.labels, maxCodePoints);
      const segments = makeSegments(snapshot.itemId, next.texts, item.spokenOffset);
      items.set(snapshot.itemId, {
        kind: "active",
        raw: snapshot.text,
        rawOffset: next.rawOffset,
        remaining: next.remaining,
        spokenOffset: segments.at(-1)?.range.end ?? item.spokenOffset,
        completed: snapshot.completed,
      });
      return { kind: "segments", segments };
    },
    selection(itemId: string, input: ReadAloudSelection): ReadonlyArray<ReadAloudSegment> {
      const speech = readAloudSpeech(input.markdown, input.skipCodeBlocks);
      const from = input.from;
      const at = from === null ? 0 : speech.sources.findIndex((source) => source >= from);
      if (at === -1 || !speech.text.trim()) return [];
      const start = from === null ? 0 : spokenWordAt(speech.text, at).start;
      const { sentences, remaining } = splitIntoSentences(speech.text.slice(start), {
        locale: options.locale,
        maxChars: Infinity,
      });
      return makeSegments(
        itemId,
        [...sentences, remaining.trim()].flatMap((text) => splitTtsText(text, maxCodePoints)),
        0,
      );
    },
    forgetItem(itemId: string): void {
      items.delete(itemId);
    },
    clear(): void {
      items.clear();
      order.clear();
    },
  };
}
