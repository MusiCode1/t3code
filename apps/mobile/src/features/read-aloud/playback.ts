import { readOverlayPlaybackTarget } from "../voice-controls/io/voiceOverlayPlayback";
import { messageInThread, messageSegments } from "../voice-controls/core/messagePlayback";
import {
  appleSystemSpeechRate,
  createEnvironmentReadAloud,
  createReadAloudController,
  type SpeechPlayback,
  type SpokenWord,
} from "@t3tools/client-runtime/read-aloud";
import { speakSpeechMath } from "@t3tools/client-runtime/voice-input";
import { markdownMathRanges } from "@t3tools/shared/markdownMath";
import { spokenWordAt, type SpeakMath } from "@t3tools/shared/read-aloud";
import { getLocale, getMessages } from "gt-react-native";
import { AsyncResult } from "effect/reactivity";
import { createAudioPlayer, createAudioPlaylist, type AudioPlaylist } from "expo-audio";
import { File, Paths } from "expo-file-system";
import * as Speech from "expo-speech";
import * as Option from "effect/Option";
import { requireOptionalNativeModule } from "expo";
import { AppState, Platform } from "react-native";
import {
  AuthOrchestrationOperateScope,
  SPEECH_SYNTHESIS_MAX_TEXT,
  type EnvironmentId,
  type ReadAloudSettings,
} from "@t3tools/contracts";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { environmentSession, readEnvironmentScope } from "../../state/session";
import { createAudioPlaybackSession, disposeAudioPlayer } from "../../lib/audioSession";
import { downloadEnvironmentFile } from "../../lib/gateway";
import { uuidv4 } from "../../lib/uuid";
import { runSpeech } from "../voice-input/voiceDestination";
// fork(voice-controls) import-voice-catalog-playback
import { prepareCatalogPlayback } from "./voiceCatalogPlayback";
// fork(voice-controls) import-voice-catalog-transport
import { voiceCatalogCredentialRevision } from "./voiceCatalogTransport";
// fork(voice-controls) import-voice-catalog-selection
import {
  catalogVoice,
  voiceSelection,
  type MobileReadAloudSettings,
} from "./voiceCatalogSelection";

type PlaybackSettings = MobileReadAloudSettings & {
  readonly previewConnection?: PreparedConnection;
};

function backgroundReadingAllowed(settings: ReadAloudSettings): boolean {
  const ref = readOverlayPlaybackTarget();
  return (
    settings.backgroundPlayback ||
    (ref !== null && messageInThread(ref, readAloudController.getSnapshot()) !== undefined)
  );
}

function pauseInBackground(settings: ReadAloudSettings) {
  const shouldPause = !backgroundReadingAllowed(settings) && AppState.currentState !== "active";
  if (shouldPause) readAloudController.pause();
  return shouldPause;
}

function watchForeground(settings: ReadAloudSettings) {
  const subscription = AppState.addEventListener("change", (state) => {
    if (!backgroundReadingAllowed(settings) && state !== "active") readAloudController.pause();
  });
  return () => subscription.remove();
}

// fork(voice-controls) navigate-android-speech
function bindMessageNavigation(update: (previous: boolean, next: boolean) => void) {
  const id = readAloudController.getSnapshot().id;
  const speech = id ? readAloudController.getReadingSpeech(id) : undefined;
  const segments = speech ? messageSegments(speech) : [];
  const index = () => {
    const at = id ? readAloudController.getSpokenOffset(id) : undefined;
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
      if (!id || readAloudController.getReadingSpeech(id) !== speech) return;
      const segment = segments[index() + direction];
      if (segment) void readAloudController.seek(id, segment.source);
    },
    remove: readAloudController.subscribeHighlight(refresh),
  };
}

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
  speech: Awaited<ReturnType<typeof environmentReadAloud.start>>,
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
        readAloudController.pause();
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
      if (event.requested) void readAloudController.resume();
      else readAloudController.pause();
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

function systemPlayback(text: string, settings: ReadAloudSettings): SpeechPlayback {
  let done: () => void = () => {};
  let fail: (error: Error) => void = () => {};
  const finished = new Promise<void>((resolve, reject) => {
    done = resolve;
    fail = reject;
  });
  let started = false;
  let offset = 0;
  let generation = 0;
  const listeners = new Set<(word: SpokenWord | null) => void>();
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
    else if (event.action === "pause") readAloudController.pause();
    else if (event.action === "interrupt") {
      interrupted = true;
      generation++;
      playing = false;
      refresh();
      void Speech.stop().catch(fail);
    } else if (event.action === "gain" && interrupted) {
      interrupted = false;
      speak(++generation);
    }
  });
  const speak = (current: number) => {
    const start = offset;
    Speech.speak(text.slice(start), {
      ...(settings.voice ? { voice: settings.voice } : {}),
      ...(settings.language !== "auto" ? { language: settings.language } : {}),
      rate: Platform.OS === "ios" ? appleSystemSpeechRate(settings.speed) : settings.speed,
      useApplicationAudioSession: true,
      onStart: () => {
        if (current === generation) {
          playing = true;
          refresh();
        }
      },
      onBoundary: (event: { charIndex: number }) => {
        if (current !== generation) return;
        offset = start + event.charIndex;
        const word = spokenWordAt(text, offset);
        for (const listener of listeners) listener(word);
      },
      onDone: () => {
        if (current === generation) {
          release();
          done();
        }
      },
      onError: (error) => {
        if (current === generation) {
          release();
          fail(error);
        }
      },
    });
  };
  const player = {
    play() {
      if (pauseInBackground(settings)) return;
      if (started && Platform.OS === "ios") {
        void Speech.resume().catch(fail);
        return;
      }
      started = true;
      const current = ++generation;
      if (!controls) return speak(current);
      const token = uuidv4();
      owner = token;
      void controls
        .beginSpeech(token, duckMusic())
        .then((granted) => {
          if (owner !== token || current !== generation) return;
          if (!granted) {
            readAloudController.pause();
            return;
          }
          navigation = bindMessageNavigation((prev, following) => {
            previous = prev;
            next = following;
            refresh();
          });
          speak(current);
        })
        .catch(fail);
    },
    pause() {
      if (Platform.OS === "ios") void Speech.pause().catch(fail);
      else {
        release();
        generation++;
        void Speech.stop().catch(fail);
      }
    },
  };
  const stopWatching = watchForeground(settings);
  const session = createAudioPlaybackSession(
    player,
    false,
    (requested) => {
      if (!requested) readAloudController.pause();
    },
    settings.backgroundPlayback,
  );
  return {
    play: async () => {
      if (pauseInBackground(settings)) return;
      if (!(await session.play())) throw new Error("Finish recording before reading aloud.");
    },
    pause: () => session.pause(),
    stop: () => {
      commands?.remove();
      release();
      stopWatching();
      session.pause();
      generation++;
      void Speech.stop().catch(() => {});
      done();
    },
    finished,
    words: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The whole speech as a file, once the environment has finished making it. */
async function downloadSpeech(url: string, signal: AbortSignal) {
  const file = new File(Paths.cache, `read-aloud-${uuidv4()}.mp3`);
  try {
    await downloadEnvironmentFile(url, file, signal);
    return file;
  } catch (error) {
    deleteSpeech(file);
    throw error;
  }
}

function deleteSpeech(file: File) {
  try {
    if (file.exists) file.delete();
  } catch {}
}

const connection = (environmentId: EnvironmentId) =>
  Option.getOrNull(
    appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(environmentId)),
  );
const environmentReadAloud = createEnvironmentReadAloud({ connection, run: runSpeech });

export const warmReadAloud = environmentReadAloud.warm;

/**
 * Words for the reply's formulas when replies render math, as screen readers say them. React Native
 * cannot run Speech Rule Engine, so the read-aloud environment reads them; without math rendering,
 * or without an environment, the reply's TeX is what is read.
 */
function prepareReadAloudMath(
  markdown: string,
  settings: PlaybackSettings,
): Promise<SpeakMath> | undefined {
  if (settings.provider === "system" || settings.provider === "off") return undefined;
  const preferences = appAtomRegistry.get(mobilePreferencesAtom);
  if (!AsyncResult.isSuccess(preferences) || !preferences.value.mathRenderingEnabled)
    return undefined;
  const environmentId = settings.environmentId;
  const prepared = environmentId ? connection(environmentId) : null;
  const formulas = markdownMathRanges(markdown);
  if (!prepared || formulas.length === 0) return undefined;
  return runSpeech(speakSpeechMath(prepared, formulas, getLocale())).then(
    ({ words }) => {
      const spoken = new Map(formulas.map((formula, index) => [formula.tex, words[index]]));
      return (tex: string) => spoken.get(tex) ?? undefined;
    },
    // An environment without formula speech reads the TeX, as the reply would without rendering.
    () => () => undefined,
  );
}

export const readAloudController = createReadAloudController<PlaybackSettings>(
  async (text, settings, signal, from) => {
    // fork(voice-catalog) selected catalog voice or an untouched server-only setup
    if ((settings.catalogVoice || settings.legacyServerVoice) && settings.environmentId) {
      const prepared = settings.previewConnection ?? connection(settings.environmentId);
      if (!prepared) throw new Error("Connect to the read-aloud environment.");
      const id = prepared.environmentId;
      const credentialRevision = voiceCatalogCredentialRevision(id);
      const initialCredentialRevision = appAtomRegistry.get(credentialRevision);
      const allowed = () => {
        if (
          connection(id) !== prepared ||
          !readEnvironmentScope(id, AuthOrchestrationOperateScope) ||
          appAtomRegistry.get(credentialRevision) !== initialCredentialRevision
        )
          return false;
        if (settings.previewConnection) return true;
        const preferences = appAtomRegistry.get(mobilePreferencesAtom);
        if (!AsyncResult.isSuccess(preferences) || preferences.waiting) return false;
        const selection = voiceSelection(
          preferences.value,
          prepared.environmentId,
          settings.projectId,
        );
        if (!selection) return !preferences.value.readAloud && Boolean(settings.legacyServerVoice);
        return JSON.stringify(catalogVoice(selection)) === JSON.stringify(settings.catalogVoice);
      };
      return prepareCatalogPlayback({
        bindNavigation: bindPlaylistNavigation,
        prepared,
        text,
        settings,
        signal,
        allowed,
        watch(listener) {
          const cleanups = [
            appAtomRegistry.subscribe(mobilePreferencesAtom, listener),
            appAtomRegistry.subscribe(credentialRevision, listener),
            appAtomRegistry.subscribe(environmentSession.preparedConnectionValueAtom(id), listener),
            appAtomRegistry.subscribe(environmentSession.sessionStateAtom(id), listener),
          ];
          return () => {
            for (const cleanup of cleanups) cleanup();
          };
        },
        ...(from === undefined ? {} : { from }),
        backgroundAllowed: () => backgroundReadingAllowed(settings),
        paused: () => readAloudController.pause(),
        resume: () => {
          void readAloudController.resume();
        },
      });
    }
    if (settings.provider === "system") {
      const voices =
        settings.voice || Platform.OS === "android" ? await Speech.getAvailableVoicesAsync() : [];
      signal.throwIfAborted();
      return systemPlayback(text, {
        ...settings,
        voice: voices.some((voice) => voice.identifier === settings.voice) ? settings.voice : "",
      });
    }
    const speech = await environmentReadAloud.start(text, settings, signal, from);
    if (Platform.OS === "android") return androidEnvironmentPlayback(speech, settings);
    const rate = speech.rate(settings.speed);
    // AVPlayer plays a stream of unknown length only at 1×, so iOS waits for the whole speech
    // to play it faster or slower.
    const file =
      Platform.OS === "ios" && rate !== 1 ? await downloadSpeech(speech.url, signal) : null;
    if (file && signal.aborted) deleteSpeech(file);
    signal.throwIfAborted();
    const player = createAudioPlayer(file?.uri ?? speech.url, { updateInterval: 500 });
    if (rate !== 1) player.setPlaybackRate(rate);

    const stopWatching = watchForeground(settings);
    const session = createAudioPlaybackSession(
      {
        play() {
          if (!pauseInBackground(settings)) player.play();
        },
        pause: (deactivateSession) => player.pause(deactivateSession),
      },
      false,
      (requested, reason) => {
        if (!requested) {
          if (reason !== "pause") player.setActiveForLockScreen(false);
          readAloudController.pause();
        }
      },
      settings.backgroundPlayback,
      // Native lock-screen Play bypasses JS, so a paused player must keep revocable ownership.
      settings.backgroundPlayback,
    );
    let timed: ReturnType<typeof speech.timedWords> | null = null;
    // The environment measures the loudness: iOS cannot tap a stream of unknown length, and
    // Android samples only with the microphone permission.
    const timedWords = () =>
      (timed ??= speech.timedWords(
        () => ({
          seconds: player.currentTime,
          rate: player.playbackRate,
          playing: player.playing,
        }),
        true,
      ));
    let done: () => void = () => {};
    const finished = new Promise<void>((resolve, reject) => {
      done = resolve;
      player.addListener("playbackStatusUpdate", (status) => {
        timed?.refresh();
        if (status.didJustFinish) resolve();
        else if (status.error) reject(new Error("Could not play the generated speech."));
        else if (
          status.playing &&
          session.requested &&
          readAloudController.getSnapshot().status === "paused"
        )
          void readAloudController.resume();
        else if (
          session.requested &&
          status.isLoaded &&
          status.duration > 0 &&
          status.currentTime < status.duration &&
          !status.playing &&
          !status.isBuffering &&
          status.timeControlStatus === "paused" &&
          readAloudController.getSnapshot().status === "playing"
        )
          readAloudController.pause();
      });
    });
    return {
      play: async () => {
        if (pauseInBackground(settings)) return;
        if (settings.backgroundPlayback)
          player.setActiveForLockScreen(true, { title: "T3 Code", artist: "Read aloud" });
        if (!(await session.play())) throw new Error("Finish recording before reading aloud.");
      },
      pause: () => session.pause(),
      stop: () => {
        timed?.stop();
        stopWatching();
        session.stop();
        disposeAudioPlayer(player);
        if (file) deleteSpeech(file);
        done();
      },
      finished,
      words: (listener) => timedWords().subscribe(listener),
      seek: (at) => {
        const seconds = timed?.secondsAt(at);
        if (seconds === undefined) return false;
        void player.seekTo(seconds).then(
          () => timed?.refresh(),
          () => {},
        );
        return true;
      },
      // A new rate is ignored on an iOS stream, so the controller reads on from the current word.
      ...(Platform.OS === "ios" && !file
        ? {}
        : {
            setSpeed: (speed: number) => {
              player.setPlaybackRate(speech.rate(speed));
              timed?.refresh();
            },
          }),
      levels: (listener) => timedWords().followLevels(listener),
    };
  },
  getMessages,
  prepareReadAloudMath,
  (settings) =>
    settings.catalogVoice || settings.legacyServerVoice
      ? 5_000
      : settings.provider === "system"
        ? undefined
        : SPEECH_SYNTHESIS_MAX_TEXT,
);
