import type { ReadAloudState } from "@t3tools/client-runtime/read-aloud";
import type { ReadAloudSpeech } from "@t3tools/shared/read-aloud";
import type { VoiceTarget } from "./voiceControls";

export function messagePlaybackId(target: VoiceTarget, messageId: string) {
  return `${JSON.stringify([target.environmentId, target.threadId])}:${messageId}`;
}

export function messageInThread(target: VoiceTarget, state: ReadAloudState) {
  return state.id?.startsWith(messagePlaybackId(target, "")) &&
    (state.status === "loading" || state.status === "playing" || state.status === "paused")
    ? state.id
    : undefined;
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

export function messagePlayback(
  state: ReadAloudState,
  segments: ReturnType<typeof messageSegments>,
  index: number,
) {
  return {
    requested: state.status !== "paused",
    waiting: state.status === "loading",
    previous: index > 0,
    next: index + 1 < segments.length,
    currentText: segments[index]?.text,
    ...(segments.length > 0 ? { index, count: segments.length } : {}),
  };
}
