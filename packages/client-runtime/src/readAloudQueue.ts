import { SPEECH_SYNTHESIS_MAX_TEXT, type ReadAloudSettings } from "@t3tools/contracts/readAloud";
import type { ReadAloudSpeech } from "@t3tools/shared/read-aloud";

export function readAloudTextLimit<Settings extends ReadAloudSettings>(
  settings: Settings,
  bufferedSize: number | undefined,
  maxText?: (settings: Settings) => number | undefined,
) {
  if (bufferedSize !== undefined) return bufferedSize;
  if (maxText) return maxText(settings);
  return settings.provider === "system" ? undefined : SPEECH_SYNTHESIS_MAX_TEXT;
}

export function segmentNavigation(
  cursor: number,
  count: number,
  attached: number,
  blocked: boolean,
) {
  return {
    previous: !blocked && cursor > 0 && cursor <= attached,
    next: !blocked && cursor < attached && cursor + 1 < count,
  };
}

export function evictReadAloudHead(cursor: number, bytes: number, count: number) {
  return cursor > 0 && (cursor > 64 || bytes > 32 * 1024 * 1024 || count > 1024);
}

export function messageSegments(speech: ReadAloudSpeech) {
  const segments: { at: number; source: number; text: string }[] = [];
  for (const block of speech.blocks) {
    const text = speech.text.slice(block.spokenStart, block.spokenEnd);
    for (const match of text.matchAll(/\S.*?(?:[.!?。！？؟…]+(?=\s|$)|(?=\n|$))/gu)) {
      const at = block.spokenStart + match.index;
      const end = at + match[0].length;
      let first = at;
      while (first < end && (speech.sources[first] ?? -1) < 0) first++;
      const source = speech.sources[first];
      if (first < end && source !== undefined && source >= 0)
        segments.push({ at, source, text: match[0] });
    }
  }
  return segments;
}
