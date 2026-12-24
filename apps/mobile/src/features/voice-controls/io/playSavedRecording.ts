import { createAudioPlayer } from "expo-audio";

import { createAudioPlaybackSession, disposeAudioPlayer } from "../../../lib/audioSession";

/** Plays once. `ended` runs a single time, however playback stops. */
export function playSavedRecording(uri: string, ended: () => void): () => void {
  const player = createAudioPlayer(uri, { updateInterval: 500 });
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
    if (status.didJustFinish || status.error) finish();
  });
  void playback.play().then(
    (accepted) => {
      if (!accepted) finish();
    },
    () => finish(),
  );
  return finish;
}
