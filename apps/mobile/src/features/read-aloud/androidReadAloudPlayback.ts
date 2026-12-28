import type {
  createReadAloudController,
  createEnvironmentReadAloud,
  createSystemSpeech,
  SpeechPlayback,
} from "@t3tools/client-runtime/read-aloud";
import { createAudioPlaylist, type AudioPlaylist } from "expo-audio";
import { Platform } from "react-native";
import { createAudioPlaybackSession } from "../../lib/audioSession";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { uuidv4 } from "../../lib/uuid";
import { readOverlayPlaybackTarget } from "../voice-controls/io/voiceOverlayPlayback";
import {
  messageInThread,
  messageSegments,
} from "@t3tools/client-runtime/voice-controls/messagePlayback";
import { requireOptionalNativeModule } from "expo";

export type PlaybackController = Pick<
  ReturnType<typeof createReadAloudController>,
  | "getSnapshot"
  | "getReadingSpeech"
  | "getSpokenOffset"
  | "seek"
  | "subscribeHighlight"
  | "pause"
  | "resume"
>;
type EnvironmentSpeech = Awaited<
  ReturnType<ReturnType<typeof createEnvironmentReadAloud>["start"]>
>;

function duckMusic() {
  const preferences = appAtomRegistry.get(mobilePreferencesAtom);
  return !AsyncResult.isSuccess(preferences) || preferences.value.readAloudMusicMode !== "pause";
}

type SystemSpeechControls = {
  beginSpeech(owner: string, duck: boolean): Promise<boolean>;
  speechState(owner: string, playing: boolean, previous: boolean, next: boolean): Promise<void>;
  endSpeech(owner: string): Promise<void>;
  addListener(
    event: "onSpeechCommand",
    callback: (event: { owner: string; action: string }) => void,
  ): { remove(): void };
};

export function androidReadAloudPlayback(
  controller: () => PlaybackController,
  pauseInBackground: (settings: ReadAloudSettings) => boolean,
  watchForeground: (settings: ReadAloudSettings) => () => void,
) {
  function backgroundReadingAllowed(settings: ReadAloudSettings): boolean {
    const ref = readOverlayPlaybackTarget();
    return (
      settings.backgroundPlayback ||
      (ref !== null && messageInThread(ref, controller().getSnapshot()) !== undefined)
    );
  }

  // fork(voice-controls) navigate-android-speech
  function bindMessageNavigation(update: (previous: boolean, next: boolean) => void) {
    const id = controller().getSnapshot().id;
    const speech = id ? controller().getReadingSpeech(id) : undefined;
    const segments = speech ? messageSegments(speech) : [];
    const index = () => {
      const at = id ? controller().getSpokenOffset(id) : undefined;
      return at === undefined
        ? -1
        : Math.max(
            0,
            segments.findLastIndex((segment) => segment.at <= at),
          );
    };
    let last = -2;
    const refresh = () => {
      const current = index();
      if (last === current) return;
      last = current;
      update(current > 0, current >= 0 && current + 1 < segments.length);
    };
    refresh();
    return {
      navigate(direction: -1 | 1) {
        if (!id || controller().getReadingSpeech(id) !== speech) return;
        const segment = segments[index() + direction];
        if (segment) void controller().seek(id, segment.source);
      },
      remove: controller().subscribeHighlight(refresh),
    };
  }

  function bindPlaylistNavigation(playlist: AudioPlaylist) {
    playlist.armReadAloud(false, 0);
    const updateMusic = () => playlist.setReadAloudDucking(duckMusic());
    updateMusic();
    const unsubscribe = appAtomRegistry.subscribe(mobilePreferencesAtom, updateMusic);
    const target = bindMessageNavigation((previous, next) =>
      playlist.setReadAloudNavigation(previous, next, true),
    );
    const subscription = playlist.addListener("readAloudStatus", (event) => {
      if (event.kind === "navigation") target.navigate(event.direction);
    });
    return () => {
      unsubscribe();
      subscription.remove();
      target.remove();
    };
  }

  function androidEnvironmentPlayback(
    speech: EnvironmentSpeech,
    settings: ReadAloudSettings,
  ): SpeechPlayback {
    const playlist = createAudioPlaylist({
      sources: [{ uri: speech.url }],
      updateInterval: 300,
      loop: "none",
    });
    playlist.playbackRate = speech.rate(settings.speed);
    const unbind = bindPlaylistNavigation(playlist);
    const stopWatching = watchForeground(settings);
    let revision = 0;
    let opensAt = 0;
    const session = createAudioPlaybackSession(
      {
        play: () => {
          if (!pauseInBackground(settings)) playlist.setReadAloudPlayback(true, ++revision);
        },
        pause: () => playlist.setReadAloudPlayback(false, ++revision),
      },
      false,
      (requested, reason) => {
        if (!requested) {
          if (reason !== "pause") playlist.setActiveForLockScreen(false);
          controller().pause();
        }
      },
      settings.backgroundPlayback,
      settings.backgroundPlayback,
    );
    const timed = speech.timedWords(
      () => ({
        seconds: opensAt + playlist.currentTime,
        rate: playlist.playbackRate,
        playing: playlist.playing,
      }),
      true,
    );
    const done = Promise.withResolvers<void>();
    const status = playlist.addListener("playlistStatusUpdate", () => timed.refresh());
    const intent = playlist.addListener("readAloudStatus", (event) => {
      if (event.revision !== revision) return;
      if (event.kind === "intent") {
        if (event.requested) void controller().resume();
        else controller().pause();
      } else if (event.kind === "state") {
        if (event.failed) done.reject(new Error("Could not play the generated speech."));
        else if (event.ended) done.resolve();
      }
    });
    return {
      async play() {
        if (pauseInBackground(settings)) return;
        if (settings.backgroundPlayback)
          playlist.setActiveForLockScreen(
            true,
            { title: "T3 Code" },
            { showPreviousTrack: true, showNextTrack: true },
          );
        if (!(await session.play())) throw new Error("Finish recording before reading aloud.");
      },
      pause: () => session.pause(),
      stop() {
        unbind();
        timed.stop();
        stopWatching();
        status.remove();
        intent.remove();
        session.stop();
        void playlist.detachReadAloud().finally(() => playlist.release());
        done.resolve();
      },
      finished: done.promise,
      words: timed.subscribe,
      setSpeed(speed) {
        playlist.playbackRate = speech.rate(speed);
      },
      seek(at) {
        const seconds = timed.secondsAt(at);
        if (seconds === undefined) return false;
        opensAt = seconds;
        playlist.clear();
        playlist.add({ uri: speech.urlAt(seconds) });
        playlist.selectReadAloud(0, 0);
        playlist.continueReadAloudPlayback();
        timed.refresh();
        return true;
      },
    };
  }

  function createAndroidSystemSpeechBridge(
    speech: Pick<
      ReturnType<typeof createSystemSpeech>,
      "speak" | "interrupt" | "fail" | "finished"
    >,
    stop: () => Promise<void>,
  ) {
    const controls =
      Platform.OS === "android"
        ? requireOptionalNativeModule<SystemSpeechControls>("T3MediaButtons")
        : null;
    let owner: string | undefined;
    let navigation: ReturnType<typeof bindMessageNavigation> | undefined;
    let playing = false;
    let previous = false;
    let next = false;
    let interrupted = false;
    const refresh = () => {
      if (owner) void controls?.speechState(owner, playing, previous, next);
    };
    const release = () => {
      navigation?.remove();
      navigation = undefined;
      if (owner) void controls?.endSpeech(owner);
      owner = undefined;
      playing = false;
      interrupted = false;
    };
    const commands = controls?.addListener("onSpeechCommand", (event) => {
      if (event.owner !== owner) return;
      if (event.action === "previous" || event.action === "next")
        navigation?.navigate(event.action === "previous" ? -1 : 1);
      else if (event.action === "pause") controller().pause();
      else if (event.action === "interrupt") {
        interrupted = true;
        playing = false;
        speech.interrupt();
        refresh();
        void stop().catch(speech.fail);
      } else if (event.action === "gain" && interrupted) {
        interrupted = false;
        speech.speak();
      }
    });
    void speech.finished.then(release, release);

    return {
      release,
      dispose() {
        commands?.remove();
        release();
      },
      onStart() {
        if (!owner || interrupted) return;
        playing = true;
        refresh();
      },
      tryPlay() {
        if (!controls) return false;
        const token = uuidv4();
        owner = token;
        void controls
          .beginSpeech(token, duckMusic())
          .then((granted) => {
            if (owner !== token || interrupted) return;
            if (!granted) {
              controller().pause();
              return;
            }
            navigation = bindMessageNavigation((prev, following) => {
              previous = prev;
              next = following;
              refresh();
            });
            speech.speak();
          })
          .catch(speech.fail);
        return true;
      },
    };
  }
  return {
    backgroundReadingAllowed,
    bindPlaylistNavigation,
    androidEnvironmentPlayback,
    createAndroidSystemSpeechBridge,
  };
}
