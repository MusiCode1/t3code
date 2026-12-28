import type { ReadAloudState } from "@t3tools/client-runtime/read-aloud";
import { messageSegments, segmentNavigation } from "@t3tools/client-runtime/read-aloud-queue";
export { messageSegments };
import type { VoiceTarget } from "./voiceControls";

export function playbackPrefix(environmentId: string, threadId: string) {
  return `${JSON.stringify([environmentId, threadId])}:`;
}

export function messagePlaybackId(target: VoiceTarget, messageId: string) {
  return playbackPrefix(target.environmentId, target.threadId) + messageId;
}

export function messageInThread(target: VoiceTarget, state: ReadAloudState) {
  return state.id?.startsWith(messagePlaybackId(target, "")) &&
    (state.status === "loading" || state.status === "playing" || state.status === "paused")
    ? state.id
    : undefined;
}

export function messagePlayback(
  state: ReadAloudState,
  segments: ReturnType<typeof messageSegments>,
  index: number,
) {
  return {
    requested: state.status !== "paused",
    waiting: state.status === "loading",
    ...segmentNavigation(index, segments.length, segments.length, false),
    currentText: segments[index]?.text,
    ...(segments.length > 0 ? { index, count: segments.length } : {}),
  };
}
