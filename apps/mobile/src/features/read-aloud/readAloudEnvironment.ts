import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import {
  consumeCloudTtsStream,
  getCloudTtsConfiguration,
  synthesizeCloudTts,
} from "@t3tools/client-runtime/voice-input";
import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import { ThreadSnapshotLoader } from "@t3tools/client-runtime/state/threads";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AtomRegistry, type Atom } from "effect/reactivity";
import { createAudioPlaylist } from "expo-audio";
import { File, Paths } from "expo-file-system";
import { AppState } from "react-native";
import { connectionAtomRuntime } from "../../connection/runtime";
import {
  acquireAudioSession,
  activateAudioSession,
  isAudioSessionOwner,
  releaseAudioSession,
} from "../../lib/audioSession";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { environmentSession, sessionHasScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { environmentThreads } from "../../state/threads";
import { runSpeech } from "../voice-input/voiceDestination";
import { createReadAloudDiagnostic } from "./readAloudDiagnostic";
import type { ReadAloudAccess } from "./readAloudController";
import { ReadAloudFailure } from "./readAloudFailure";
import { createReadAloudSession } from "./readAloudSession";
import { readAloudStreamFileFactory } from "./readAloudStreamFile";
import type { SpeakableLabels } from "@t3tools/voice-kit/speakable";

export function createEnvironmentReadAloudSession(options: {
  readonly ref: ScopedThreadRef;
  readonly locale: string;
  readonly labels: SpeakableLabels;
  readonly changed: () => void;
}) {
  const { ref } = options;
  const preparedAtom = environmentSession.preparedConnectionValueAtom(ref.environmentId);
  const configAtom = serverEnvironment.configValueAtom(ref.environmentId);
  const sessionAtom = environmentSession.sessionStateAtom(ref.environmentId);
  const presentationAtom = environmentPresentations.presentationAtom(ref.environmentId);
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
    return {
      kind: "ready",
      environment: config.environment,
      permitted: true,
      runDispatchProvenance: config.runDispatchProvenance,
      configured: config.settings.cloudTts.voiceId !== null,
      drivers: new Map(config.providers.map((provider) => [provider.instanceId, provider.driver])),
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
    mountThread: (thread) =>
      appAtomRegistry.mount(environmentThreads.stateAtom(thread.environmentId, thread.threadId)),
    watchAccess(_thread, listener) {
      const cleanups = (
        [preparedAtom, configAtom, sessionAtom, presentationAtom] as ReadonlyArray<
          Atom.Atom<unknown>
        >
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
    configurationIdentity: () =>
      JSON.stringify(appAtomRegistry.get(configAtom)?.settings.cloudTts) ?? "null",
    configuration: (signal, canSend) =>
      runSpeech(getCloudTtsConfiguration(prepared()), signal, canSend),
    synthesize: (text, signal, canSend) =>
      runSpeech(synthesizeCloudTts(prepared(), text, canSend), signal, canSend),
    ...(openStream === undefined ? {} : { openStream }),
    stream(configuration, text, signal, canSend, append) {
      const connection = prepared();
      const current = () =>
        canSend() && Option.getOrNull(appAtomRegistry.get(preparedAtom)) === connection;
      const voiceId = configuration.voiceId;
      if (
        voiceId === null ||
        connection.descriptor?.capabilities.cloudVoiceSynthesisStream === false
      )
        throw new ReadAloudFailure("configuration");
      return runSpeech(
        consumeCloudTtsStream(
          connection,
          { provider: configuration.provider, voiceId, text, requestId: uuidv4() },
          signal,
          current,
          append,
        ),
        signal,
        current,
      );
    },
    acquire(cancel) {
      const token = acquireAudioSession("playback", cancel);
      return {
        owns: () => isAudioSessionOwner(token),
        activate: () => activateAudioSession(token, { androidReadAloud: true }),
        release: () => releaseAudioSession(token),
      };
    },
    native() {
      if (AppState.currentState !== "active") throw new ReadAloudFailure("audio");
      const playlist = createAudioPlaylist({ sources: [], loop: "none" });
      let detached: Promise<void> | undefined;
      playlist.setActiveForLockScreen(
        true,
        { title: "T3 Code" },
        { showNextTrack: true, showPreviousTrack: true },
      );
      return {
        add: (uri) => playlist.add({ uri }),
        select: (index) => playlist.skipTo(index),
        remove: (index) => playlist.removeReadAloudSource(index),
        requestPlay: (requested, revision) => playlist.setReadAloudPlayback(requested, revision),
        continueRequested: () => playlist.continueReadAloudPlayback(),
        listen: (listener) => {
          const subscription = playlist.addListener("readAloudStatus", listener);
          return () => subscription.remove();
        },
        detach() {
          detached ??= playlist.detachReadAloud().then(() => {
            playlist.release();
          });
          return detached!;
        },
      };
    },
    async write(bytes) {
      const file = new File(Paths.cache, `t3-read-aloud-${uuidv4()}.mp3`);
      try {
        await file.write(bytes);
      } catch {
        if (file.exists) file.delete();
        throw new ReadAloudFailure("cache");
      }
      return {
        uri: file.uri,
        remove: () => {
          if (file.exists) file.delete();
        },
      };
    },
    now: Date.now,
    schedule(callback, delay) {
      const timer = setTimeout(callback, delay);
      return () => clearTimeout(timer);
    },
  });
}
