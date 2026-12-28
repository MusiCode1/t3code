import type { SpeechPlayback, SpokenWord } from "@t3tools/client-runtime/read-aloud";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { getCloudTtsConfiguration } from "@t3tools/client-runtime/voice-input";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { spokenWordAt } from "@t3tools/shared/read-aloud";
import { createAudioPlaylist } from "expo-audio";
import { AppState } from "react-native";
import { createAudioPlaybackSession } from "../../lib/audioSession";
import { readEnvironmentScope } from "../../state/session";
import { runSpeech } from "../voice-input/voiceDestination";
import type { ReadAloudFile } from "./readAloudPlayback";
import { ReadAloudFailure } from "./readAloudFailure";
import { readAloudStreamFileFactory } from "./readAloudStreamFile";
import type { MobileReadAloudSettings } from "./voiceCatalogSelection";
import { writeReadAloudAudioFile } from "./voiceCatalogAudioFile";
import {
  bufferCatalogAudio,
  bufferLegacyServerAudio,
  streamCatalogAudio,
  streamLegacyServerAudio,
} from "./voiceCatalogTransport";

function deferredAudio() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

export async function prepareCatalogPlayback(input: {
  readonly bindNavigation?: (playlist: ReturnType<typeof createAudioPlaylist>) => () => void;
  readonly prepared: PreparedConnection;
  readonly text: string;
  readonly settings: MobileReadAloudSettings;
  readonly signal: AbortSignal;
  readonly from?: number;
  readonly allowed: () => boolean;
  readonly watch: (onChanged: () => void) => () => void;
  readonly backgroundAllowed?: () => boolean;
  readonly paused: () => void;
  readonly resume: () => void;
}): Promise<SpeechPlayback> {
  const { prepared, settings, signal, allowed } = input;
  const backgroundAllowed = input.backgroundAllowed ?? (() => settings.backgroundPlayback);
  const from = input.from ?? 0;
  const text = input.text.slice(from);
  const localAbort = new AbortController();
  const requestSignal = localAbort.signal;
  const abort = () => localAbort.abort();
  signal.throwIfAborted();
  signal.addEventListener("abort", abort, { once: true });
  const stopWatching = input.watch(() => {
    if (!allowed()) abort();
  });
  const unbind = () => {
    signal.removeEventListener("abort", abort);
    stopWatching();
  };
  const canSend = () =>
    !requestSignal.aborted &&
    allowed() &&
    readEnvironmentScope(prepared.environmentId, AuthOrchestrationOperateScope);
  let source: ReadAloudFile | undefined;
  let streaming: Promise<void> | undefined;
  let playlist: ReturnType<typeof createAudioPlaylist>;
  try {
    if (!canSend()) throw new ReadAloudFailure("authorization");
    const voice = settings.catalogVoice;
    const legacy = voice
      ? null
      : await runSpeech(getCloudTtsConfiguration(prepared), requestSignal, canSend);
    if (legacy && (!legacy.configured || legacy.voiceId !== settings.legacyServerVoice))
      throw new ReadAloudFailure("configuration");
    const open =
      voice?.provider !== "gemini" &&
      (voice || prepared.descriptor?.capabilities.cloudVoiceSynthesisStream === true)
        ? readAloudStreamFileFactory()
        : undefined;
    if (open) {
      const file = await open();
      source = file;
      const ready = deferredAudio();
      const append = async (chunk: Uint8Array) => {
        await file.append(chunk);
        ready.resolve();
      };
      streaming = (
        voice
          ? streamCatalogAudio(prepared, voice, text, requestSignal, canSend, append)
          : streamLegacyServerAudio(prepared, legacy!, text, requestSignal, canSend, append)
      ).then(() => file.finish());
      void streaming.catch(ready.reject);
      await ready.promise;
    } else {
      const bytes = voice
        ? await bufferCatalogAudio(prepared, voice, text, requestSignal, canSend)
        : await bufferLegacyServerAudio(prepared, text, requestSignal, canSend);
      source = writeReadAloudAudioFile(bytes, voice?.provider === "gemini" ? "wav" : "mp3");
    }
    if (!canSend()) throw new ReadAloudFailure("authorization");
    playlist = createAudioPlaylist({
      sources: [{ uri: source.uri }],
      updateInterval: 300,
      loop: "none",
    });
    playlist.playbackRate = settings.speed;
  } catch (error) {
    abort();
    unbind();
    source?.remove();
    throw error;
  }
  const audioFile = source;
  const done = deferredAudio();
  const revoked = () => done.reject(new ReadAloudFailure("authorization"));
  requestSignal.addEventListener("abort", revoked, { once: true });
  void done.promise.catch(() => {});
  void streaming?.catch(done.reject);
  let stopStarted = false;
  let requested = false;
  const words = new Set<(word: SpokenWord | null) => void>();
  let revision = 0;
  const session = createAudioPlaybackSession(
    {
      play: () => playlist.setReadAloudPlayback(true, ++revision),
      pause: () => playlist.setReadAloudPlayback(false, ++revision),
    },
    false,
    (requested) => {
      if (!requested) input.paused();
    },
    settings.backgroundPlayback,
    settings.backgroundPlayback,
  );
  const unbindNavigation = input.bindNavigation?.(playlist);
  const intent = playlist.addListener("readAloudStatus", (event) => {
    if (event.revision !== revision || event.kind === "focus" || event.kind === "navigation")
      return;
    if (event.kind === "intent") {
      if (event.requested && !requested) input.resume();
      else if (!event.requested && requested) input.paused();
    } else if (event.failed) done.reject(new ReadAloudFailure("audio"));
    else if (event.ended) done.resolve();
  });
  const status = playlist.addListener("playlistStatusUpdate", (event) => {
    if (event.duration > 0) {
      const cursor =
        from +
        Math.min(text.length - 1, Math.floor((event.currentTime / event.duration) * text.length));
      const word = spokenWordAt(input.text, cursor);
      for (const listener of words) listener(word);
    }
  });
  const visibility = AppState.addEventListener("change", (state) => {
    if (!backgroundAllowed() && state !== "active") input.paused();
  });
  return {
    async play() {
      if (!canSend()) throw new ReadAloudFailure("authorization");
      if (!backgroundAllowed() && AppState.currentState !== "active") {
        input.paused();
        return;
      }
      requested = true;
      if (settings.backgroundPlayback)
        playlist.setActiveForLockScreen(
          true,
          { title: "T3 Code", artist: "Read aloud" },
          { showPreviousTrack: true, showNextTrack: true },
        );
      if (!(await session.play())) throw new ReadAloudFailure("audio");
    },
    pause() {
      requested = false;
      session.pause();
    },
    stop() {
      if (stopStarted) return;
      stopStarted = true;
      requestSignal.removeEventListener("abort", revoked);
      abort();
      unbind();
      visibility.remove();
      status.remove();
      unbindNavigation?.();
      intent.remove();
      session.stop();
      playlist.setActiveForLockScreen(false);
      void playlist
        .detachReadAloud()
        .catch(() => {})
        .finally(() => {
          playlist.release();
          audioFile.remove();
        });
      done.resolve();
    },
    finished: done.promise,
    setSpeed(speed) {
      playlist.playbackRate = speed;
    },
    words(listener) {
      words.add(listener);
      return () => {
        words.delete(listener);
      };
    },
  };
}
