import { createAudioPlayer } from "expo-audio";

import { createAudioPlaybackSession, disposeAudioPlayer } from "../../../lib/audioSession";

/** Plays once. `ended` runs a single time, however playback stops. */
export function playSavedRecording(
  uri: string,
  ended: () => void,
  onProgress?: (progress: number) => void,
): () => void {
  const player = createAudioPlayer(uri, { updateInterval: onProgress ? 100 : 500 });
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    subscription.remove();
    playback.stop();
    disposeAudioPlayer(player);
    ended();
  };
  const playback = createAudioPlaybackSession(player, false, (requested) => {
    if (!requested) finish();
  });
  const subscription = player.addListener("playbackStatusUpdate", (status) => {
    if (status.didJustFinish || status.error) {
      finish();
      return;
    }
    if (onProgress && status.duration > 0) {
      onProgress(Math.max(0, Math.min(1, status.currentTime / status.duration)));
    }
  });
  void playback.play().then(
    (accepted) => {
      if (!accepted) finish();
    },
    () => finish(),
  );
  return finish;
}
