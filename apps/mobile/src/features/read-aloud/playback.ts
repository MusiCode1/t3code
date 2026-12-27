import {
  appleSystemSpeechRate,
  createEnvironmentReadAloud,
  createReadAloudController,
  createSystemSpeech,
  type SpeechPlayback,
} from "@t3tools/client-runtime/read-aloud";
import { speakSpeechMath } from "@t3tools/client-runtime/voice-input";
import { markdownMathRanges } from "@t3tools/shared/markdownMath";
import type { SpeakMath } from "@t3tools/shared/read-aloud";
import { getLocale, getMessages } from "gt-react-native";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { createAudioPlayer } from "expo-audio";
import { File, Paths } from "expo-file-system";
import * as Speech from "expo-speech";
import * as Option from "effect/Option";
import { AppState, Platform } from "react-native";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { environmentSession, readEnvironmentScope } from "../../state/session";
import { createAudioPlaybackSession, disposeAudioPlayer } from "../../lib/audioSession";
import { uuidv4 } from "../../lib/uuid";
import { runSpeech } from "../voice-input/voiceDestination";
import { readOverlayPlaybackTarget } from "../voice-controls/io/voiceOverlayPlayback";
import { messageInThread } from "../voice-controls/core/messagePlayback";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { SPEECH_SYNTHESIS_MAX_TEXT } from "@t3tools/contracts/readAloud";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { downloadEnvironmentFile } from "../../lib/gateway";
// fork(voice-controls) import-voice-catalog-playback
import { prepareCatalogPlayback } from "./voiceCatalogPlayback";
// fork(voice-controls) import-voice-catalog-transport
import { voiceCatalogCredentialRevision } from "./voiceCatalogTransport";
// fork(voice-controls) import-voice-catalog-selection
import { catalogVoice } from "./voiceCatalogSelection";
import { voiceSelection } from "./voiceCatalogSelection";
import type { MobileReadAloudSettings } from "./voiceCatalogSelection";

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

function systemPlayback(text: string, settings: ReadAloudSettings): SpeechPlayback {
  const speech = createSystemSpeech({
    text,
    voice: JSON.stringify([settings.voice, settings.language]),
    speakPiece: (piece, { onWord, onDone, onError }) =>
      Speech.speak(piece, {
        ...(settings.voice ? { voice: settings.voice } : {}),
        ...(settings.language !== "auto" ? { language: settings.language } : {}),
        rate: Platform.OS === "ios" ? appleSystemSpeechRate(settings.speed) : settings.speed,
        useApplicationAudioSession: true,
        onBoundary: (event: { charIndex: number }) => onWord(event.charIndex),
        onDone,
        onError,
      }),
  });
  let started = false;
  const player = {
    play() {
      if (pauseInBackground(settings)) return;
      if (started && Platform.OS === "ios") {
        void Speech.resume().catch(speech.fail);
        return;
      }
      started = true;
      speech.speak();
    },
    pause() {
      if (Platform.OS === "ios") void Speech.pause().catch(speech.fail);
      else {
        speech.interrupt();
        void Speech.stop().catch(speech.fail);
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
      stopWatching();
      session.pause();
      speech.interrupt();
      void Speech.stop().catch(() => {});
      speech.finish();
    },
    finished: speech.finished,
    position: speech.position,
    words: speech.words,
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
    const rate = speech.rate(settings.speed);
    // AVPlayer needs a finite file to play at a rate other than 1×.
    const file =
      Platform.OS === "ios" && rate !== 1 ? await downloadSpeech(speech.url, signal) : null;
    if (file && signal.aborted) deleteSpeech(file);
    signal.throwIfAborted();
    const player = createAudioPlayer(file?.uri ?? speech.url, { updateInterval: 500 });
    if (rate !== 1) player.setPlaybackRate(rate);
    // Where in the speech the player's audio starts: Android opens it again to seek.
    let opensAt = 0;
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
          seconds: opensAt + player.currentTime,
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
          // ExoPlayer can be ready with no known duration for streamed speech.
          (Platform.OS === "android"
            ? status.playbackState === "ready"
            : status.duration > 0 && status.currentTime < status.duration) &&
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
        if (Platform.OS === "android") {
          // ExoPlayer cannot seek a stream of unknown length; the environment opens it there.
          opensAt = seconds;
          player.replace(speech.urlAt(seconds));
          timed?.refresh();
        } else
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
  {
    // fork(cloud-tts-catalog): Catalog voices take longer text than one environment request.
    maxText: (settings) =>
      settings.catalogVoice || settings.legacyServerVoice
        ? 5_000
        : settings.provider === "system"
          ? undefined
          : SPEECH_SYNTHESIS_MAX_TEXT,
    bufferedChunkSize: async (settings, signal) =>
      Platform.OS === "ios" && (await environmentReadAloud.usesPlayerSpeed(settings, signal))
        ? 200
        : undefined,
  },
);
