import { overlayPlaybackAllowed } from "../voice-controls/io/voiceOverlayPlayback";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts/readAloud";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { getCloudTtsConfiguration } from "@t3tools/client-runtime/voice-input";
import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import {
  snapshotApplicationFacts,
  ThreadSnapshotLoader,
} from "@t3tools/client-runtime/state/threads";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type * as Atom from "effect/reactivity/Atom";
import { createAudioPlaylist } from "expo-audio";
import { getMessages, msg } from "gt-react-native";
import { AppState, ToastAndroid } from "react-native";
import { connectionAtomRuntime } from "../../connection/runtime";
import {
  acquireAudioSession,
  activateAudioSession,
  isAudioSessionOwner,
  releaseAudioSession,
} from "../../lib/audioSession";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { environmentPresentations } from "../../state/presentation";
import { environmentSession, sessionHasScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { environmentThreads, environmentThreadShells } from "../../state/threads";
import { runSpeech } from "../voice-input/voiceDestination";
import { createReadAloudDiagnostic } from "./readAloudDiagnostic";
import type { ReadAloudAccess } from "./readAloudController";
import { ReadAloudFailure } from "./readAloudFailure";
import { createReadAloudSession } from "./readAloudSession";
import type { ReadAloudNativeEvent } from "./readAloudPlayback";
import { readAloudStreamFileFactory } from "./readAloudStreamFile";
import type { SpeakableLabels } from "@t3tools/voice-kit/speakable";
// fork(voice-catalog) environment-scoped automatic playback
import {
  asLegacyServerVoice,
  automaticAudioFormat,
  automaticAudioValidator,
  automaticVoiceConfiguration,
  synthesizeAutomaticAudio,
} from "./voiceCatalogAutomatic";
import { writeReadAloudAudioFile } from "./voiceCatalogAudioFile";
import { catalogVoice, playbackOptions, voiceSelection } from "./voiceCatalogSelection";
import {
  streamCatalogAudio,
  streamLegacyServerAudio,
  voiceCatalogCredentialRevision,
} from "./voiceCatalogTransport";

export function createEnvironmentReadAloudSession(options: {
  readonly ref: ScopedThreadRef;
  readonly locale: string;
  readonly labels: SpeakableLabels;
  readonly changed: () => void;
}) {
  const { ref } = options;
  const preparedAtom = environmentSession.preparedConnectionValueAtom(ref.environmentId);
  const credentialRevision = voiceCatalogCredentialRevision(ref.environmentId);
  const configAtom = serverEnvironment.configValueAtom(ref.environmentId);
  const sessionAtom = environmentSession.sessionStateAtom(ref.environmentId);
  const presentationAtom = environmentPresentations.presentationAtom(ref.environmentId);
  let projectId: ProjectId | undefined;
  const preference = () => {
    // The shell can be missing for a moment while reconnecting; the voice must not change then.
    projectId =
      appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref))?.projectId ?? projectId;
    const result = appAtomRegistry.get(mobilePreferencesAtom);
    const preferences = AsyncResult.isSuccess(result) ? result.value : undefined;
    return {
      ready: AsyncResult.isSuccess(result) && !result.waiting,
      duckMusic: preferences?.readAloudMusicMode !== "pause",
      selection: voiceSelection(preferences, ref.environmentId, projectId),
      settings: {
        ...(preferences?.readAloud ?? DEFAULT_READ_ALOUD_SETTINGS),
        ...(preferences?.readAloudPlayback && playbackOptions(preferences.readAloudPlayback)),
      },
    };
  };
  const access = (): ReadAloudAccess => {
    const presentation = appAtomRegistry.get(presentationAtom);
    const session = appAtomRegistry.get(sessionAtom);
    const config = appAtomRegistry.get(configAtom);
    if (sessionDeniesScope(session, AuthOrchestrationOperateScope))
      return { kind: "unavailable", reason: "scope" };
    if (
      !sessionHasScope(session, AuthOrchestrationOperateScope) ||
      presentation?.connection.phase !== "connected" ||
      Option.isNone(appAtomRegistry.get(preparedAtom))
    )
      return { kind: "reconnecting" };
    if (!config) return { kind: "unavailable", reason: "connection" };
    if (config.environment.environmentId !== ref.environmentId)
      return { kind: "unavailable", reason: "identity" };
    const { selection, ready } = preference();
    if (!ready) return { kind: "reconnecting" };
    return {
      kind: "ready",
      environment: config.environment,
      permitted: true,
      runDispatchProvenance: config.runDispatchProvenance,
      configured: selection
        ? automaticVoiceConfiguration(selection).configured
        : config.settings.cloudTts.voiceId !== null,
    };
  };
  const prepared = () => {
    const connection = Option.getOrNull(appAtomRegistry.get(preparedAtom));
    if (!connection || connection.environmentId !== ref.environmentId)
      throw new ReadAloudFailure("authorization");
    return connection;
  };
  const openStream = readAloudStreamFileFactory();
  return createReadAloudSession({
    ...options,
    sessionId: uuidv4(),
    diagnostic: createReadAloudDiagnostic(process.env.EXPO_PUBLIC_T3_READ_ALOUD_DIAGNOSTICS),
    access,
    toolDescriptions: {
      enabled: () => {
        const preferences = appAtomRegistry.get(mobilePreferencesAtom);
        return (
          AsyncResult.isSuccess(preferences) && preferences.value.readToolDescriptions === true
        );
      },
      now: Date.now,
    },
    mountThread: (thread) =>
      appAtomRegistry.mount(environmentThreads.stateAtom(thread.environmentId, thread.threadId)),
    currentFacts(thread) {
      const state = AsyncResult.value(
        appAtomRegistry.get(environmentThreads.stateAtom(thread.environmentId, thread.threadId)),
      );
      const projection = Option.flatMap(state, (current) => current.data);
      return Option.isSome(projection) ? snapshotApplicationFacts(projection.value) : [];
    },
    watchAccess(_thread, listener) {
      const cleanups = (
        [
          preparedAtom,
          configAtom,
          sessionAtom,
          presentationAtom,
          mobilePreferencesAtom,
          credentialRevision,
        ] as ReadonlyArray<Atom.Atom<unknown>>
      ).map((atom) => appAtomRegistry.subscribe(atom, listener));
      return () => {
        for (const cleanup of cleanups) cleanup();
      };
    },
    async requestBoundary(thread, signal) {
      const connection = prepared();
      const context = await Effect.runPromise(
        AtomRegistry.getResult(appAtomRegistry, connectionAtomRuntime),
        { signal },
      );
      signal.throwIfAborted();
      if (connection !== prepared()) throw new ReadAloudFailure("authorization");
      const snapshot = await Effect.runPromise(
        ThreadSnapshotLoader.pipe(
          Effect.flatMap((loader) => loader.load(connection, thread.threadId)),
          Effect.provide(context),
        ),
        { signal },
      );
      signal.throwIfAborted();
      if (
        connection !== prepared() ||
        snapshot._tag !== "present" ||
        snapshot.snapshot.projection.thread.id !== thread.threadId
      )
        throw new ReadAloudFailure("failed");
      return { ref: thread, snapshotSequence: snapshot.snapshot.snapshotSequence };
    },
    configurationIdentity: () => {
      const { selection, settings } = preference();
      return JSON.stringify([
        selection ?? appAtomRegistry.get(configAtom)?.settings.cloudTts,
        appAtomRegistry.get(credentialRevision),
        settings.language,
        settings.backgroundPlayback,
      ]);
    },
    configuration: (signal, canSend) => {
      const { selection } = preference();
      return selection
        ? Promise.resolve(automaticVoiceConfiguration(selection))
        : runSpeech(getCloudTtsConfiguration(prepared()), signal, canSend);
    },
    synthesize(text, signal, canSend) {
      const connection = prepared();
      const { selection, settings } = preference();
      return synthesizeAutomaticAudio(
        connection,
        selection,
        settings,
        options.locale,
        text,
        signal,
        () => canSend() && Option.getOrNull(appAtomRegistry.get(preparedAtom)) === connection,
      );
    },
    ...(openStream === undefined ? {} : { openStream }),
    stream(configuration, text, signal, canSend, append) {
      const connection = prepared();
      const current = () =>
        canSend() && Option.getOrNull(appAtomRegistry.get(preparedAtom)) === connection;
      const selection = preference().selection;
      const voice = selection && catalogVoice(selection);
      if (voice) return streamCatalogAudio(connection, voice, text, signal, current, append);
      return streamLegacyServerAudio(
        connection,
        asLegacyServerVoice(configuration),
        text,
        signal,
        current,
        append,
      );
    },
    validateAudio: (bytes) => automaticAudioValidator(preference().selection)(bytes),
    acquire(cancel) {
      const token = acquireAudioSession("playback", cancel);
      return {
        owns: () => isAudioSessionOwner(token),
        activate: () =>
          activateAudioSession(token, {
            androidReadAloud: true,
            // The thread session enforces background access before changing playback intent.
            backgroundPlayback: true,
          }),
        release: () => releaseAudioSession(token),
      };
    },
    native() {
      if (AppState.currentState !== "active" && !overlayPlaybackAllowed(ref)) {
        throw new ReadAloudFailure("audio");
      }
      const playlist = createAudioPlaylist({ sources: [], loop: "none" });
      let detached: Promise<void> | undefined;
      playlist.setReadAloudDucking(preference().duckMusic);
      playlist.playbackRate = preference().settings.speed;
      const updateSpeed = appAtomRegistry.subscribe(mobilePreferencesAtom, () => {
        playlist.setReadAloudDucking(preference().duckMusic);
        playlist.playbackRate = preference().settings.speed;
      });
      if (preference().settings.backgroundPlayback)
        playlist.setActiveForLockScreen(
          true,
          { title: "T3 Code" },
          { showNextTrack: true, showPreviousTrack: true },
        );
      let lastRevision = 0;
      let notify: ((event: ReadAloudNativeEvent) => void) | undefined;
      const background = () =>
        preference().settings.backgroundPlayback || overlayPlaybackAllowed(ref);
      const visibility = AppState.addEventListener("change", (state) => {
        if (background() || state === "active") return;
        playlist.setReadAloudPlayback(false, lastRevision);
        notify?.({ kind: "intent", requested: false, revision: lastRevision });
      });
      return {
        navigation: (previous, next, active) =>
          playlist.setReadAloudNavigation(previous, next, active),
        add: (uri) => playlist.add({ uri }),
        arm: (requested, revision) => {
          lastRevision = revision;
          playlist.armReadAloud(requested, revision);
        },
        select: (index, selection) => playlist.selectReadAloud(index, selection),
        remove: (index) => playlist.removeReadAloudSource(index),
        requestPlay: (requested, revision) => {
          lastRevision = revision;
          playlist.setReadAloudPlayback(
            requested && (background() || AppState.currentState === "active"),
            revision,
          );
        },
        continueRequested: () => playlist.continueReadAloudPlayback(),
        listen: (listener) => {
          notify = listener;
          const subscription = playlist.addListener("readAloudStatus", (event) => {
            if (
              event.kind === "focus" &&
              event.focus === "denied" &&
              event.revision === lastRevision
            ) {
              void getMessages().then((m) =>
                ToastAndroid.show(m(msg("Could not read aloud")), ToastAndroid.SHORT),
              );
            }
            listener(event);
          });
          return () => {
            notify = undefined;
            subscription.remove();
          };
        },
        detach() {
          if (!detached) {
            visibility.remove();
            updateSpeed();
          }
          detached ??= playlist.detachReadAloud().then(() => {
            playlist.release();
          });
          return detached!;
        },
      };
    },
    write: (bytes) =>
      Promise.resolve(writeReadAloudAudioFile(bytes, automaticAudioFormat(preference().selection))),
    now: Date.now,
    schedule(callback, delay) {
      const timer = setTimeout(callback, delay);
      return () => clearTimeout(timer);
    },
  });
}
