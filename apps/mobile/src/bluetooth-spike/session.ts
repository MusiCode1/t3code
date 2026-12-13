import { AudioModule, createAudioPlayer, createAudioPlaylist, setAudioModeAsync } from "expo-audio";
import type { AudioPlayer, AudioPlaylist } from "expo-audio";
import { msg } from "gt-react-native";
import { m } from "../i18n/messages";

import {
  acquireAudioSession,
  activateAudioSession,
  releaseAudioSession,
} from "../lib/audioSession";

export type Scenario = "playlist" | "single" | "empty";
export type SessionMode = "basic" | "lockscreen";
type Player = AudioPlayer | AudioPlaylist;

export interface PlaybackState {
  playing: boolean;
  loaded: boolean;
  items: number;
  index: number;
}

const tracks = [
  require("./bt_spike_low.mp3"),
  require("./bt_spike_middle.mp3"),
  require("./bt_spike_high.mp3"),
] as [number, number, number];

const native = AudioModule as typeof AudioModule & {
  btSpikeMark(runId: string, marker: string): Promise<void>;
};

export function mark(runId: string, marker: string) {
  return native.btSpikeMark(runId, marker);
}

export async function createSpikeSession(
  runId: string,
  mode: SessionMode,
  scenario: Scenario,
  onStatus: (state: PlaybackState) => void,
) {
  const sources = scenario === "playlist" ? tracks : [];
  await mark(runId, `create-${mode}-${scenario}`);
  const owner = acquireAudioSession("playback");

  let player: Player | undefined;
  let cleared = false;
  try {
    if (!(await activateAudioSession(owner)))
      throw new Error("Could not acquire the audio session.");
    await setAudioModeAsync({ shouldPlayInBackground: true, interruptionMode: "doNotMix" });

    if (scenario === "single") {
      const single = createAudioPlayer(tracks[1]);
      player = single;
      single.loop = true;
    } else {
      player = createAudioPlaylist({ sources, loop: "single" });
      if (scenario === "playlist") player.skipTo(1);
    }
    if (mode === "lockscreen") {
      player.setActiveForLockScreen(
        true,
        { title: m(msg("T3 Bluetooth Diagnostics")) },
        { showNextTrack: scenario === "playlist", showPreviousTrack: scenario === "playlist" },
      );
    }
    await mark(runId, "session-created");
  } catch (error) {
    try {
      if (player) disposePlayer(player);
    } finally {
      await releaseAudioSession(owner);
    }
    throw error;
  }

  const livePlayer = player;
  const subscribe = () => {
    if ("trackCount" in livePlayer) {
      const update = (status: AudioPlaylist["currentStatus"]) => {
        onStatus({
          playing: status.playing,
          loaded: status.isLoaded,
          items: status.trackCount,
          index: status.currentIndex,
        });
      };
      update(livePlayer.currentStatus);
      return livePlayer.addListener("playlistStatusUpdate", update);
    }

    const update = (status: AudioPlayer["currentStatus"]) => {
      onStatus({
        playing: status.playing,
        loaded: status.isLoaded,
        items: cleared ? 0 : 1,
        index: 0,
      });
    };
    update(livePlayer.currentStatus);
    return livePlayer.addListener("playbackStatusUpdate", update);
  };
  const subscription = subscribe();

  return {
    async play() {
      await mark(runId, "play");
      livePlayer.play();
    },
    async pause() {
      await mark(runId, "pause");
      livePlayer.pause();
    },
    async resetPosition() {
      await mark(runId, "reset-position");
      if ("trackCount" in livePlayer && livePlayer.trackCount > 1) livePlayer.skipTo(1);
      else await livePlayer.seekTo(0);
    },
    async clear() {
      await mark(runId, "clear-to-idle");
      cleared = true;
      livePlayer.pause();
      if ("trackCount" in livePlayer) livePlayer.clear();
      else livePlayer.replace(null);
    },
    markTrial(label: string) {
      return mark(runId, label);
    },
    async release() {
      subscription.remove();
      try {
        await mark(runId, "release");
      } finally {
        try {
          disposePlayer(livePlayer);
        } finally {
          await releaseAudioSession(owner);
        }
      }
      await mark(runId, "release-requested");
    },
  };
}

function disposePlayer(player: Player) {
  try {
    player.pause();
    if ("trackCount" in player) player.destroy();
    else player.remove();
  } finally {
    player.release();
  }
}

export type SpikeSession = Awaited<ReturnType<typeof createSpikeSession>>;
