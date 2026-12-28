import { useMemo, useSyncExternalStore } from "react";
import { useGT } from "gt-react-native";
import { readAloudController as player } from "../read-aloud/playback";
import { alertReadAloudError } from "../read-aloud/ReadAloudButton";
import {
  messageInThread,
  messagePlayback,
  messageSegments,
} from "@t3tools/client-runtime/voice-controls/messagePlayback";
import type { VoiceTarget } from "@t3tools/client-runtime/voice-controls/voiceControls";

export function useMessagePlayback(target: VoiceTarget) {
  const gt = useGT();
  const state = useSyncExternalStore(player.subscribe, player.getSnapshot);
  const id = messageInThread(target, state);
  const speech = id ? player.getReadingSpeech(id) : undefined;
  const segments = useMemo(() => (speech ? messageSegments(speech) : []), [speech]);
  const index = useSyncExternalStore(player.subscribeHighlight, () => {
    const at = id ? player.getSpokenOffset(id) : undefined;
    if (at === undefined) return 0;
    return Math.max(
      0,
      segments.findLastIndex((segment) => segment.at <= at),
    );
  });
  if (!id) return undefined;
  const current = () => player.getSnapshot() === state && player.getReadingSpeech(id) === speech;
  const report = () => alertReadAloudError(id, gt`Could not read aloud`);
  return {
    playback: messagePlayback(state, segments, index),
    invoke(action: "previous" | "next" | "stopCurrent" | "pause" | "play") {
      if (!current()) return;
      if (action === "stopCurrent") return player.stop();
      if (action === "pause") return player.pause();
      if (action === "play") {
        void player.resume().then(report);
        return;
      }
      const segment = segments[index + (action === "next" ? 1 : -1)];
      if (segment) void player.seek(id, segment.source)?.then(report);
    },
  };
}
