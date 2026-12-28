import { sameThread } from "@t3tools/client-runtime/voice-controls/phoneShare";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useCallback, useSyncExternalStore } from "react";
import { connectionAtomRuntime } from "../../../connection/runtime";
import { uuidv4 } from "../../../lib/uuid";
import { appAtomRegistry } from "../../../state/atom-registry";
import { mobilePreferencesAtom } from "../../../state/preferences";
import { serverEnvironment } from "../../../state/server";
import { addPhoneShareChangedListener, androidVoiceOverlay } from "./androidVoiceOverlay";
import { readVoiceTargetAccess } from "./sendVoiceTranscript";
import { createPhoneSharing, IDLE_SNAPSHOT, type AssistantLabels } from "./phoneSharingChannels";

const { screen, media } = createPhoneSharing({
  registry: appAtomRegistry,
  runtime: connectionAtomRuntime,
  id: uuidv4,
  native: androidVoiceOverlay,
  access: readVoiceTargetAccess,
  listen: addPhoneShareChangedListener,
  async exchange({ environmentId }, input) {
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.exchangePhone,
      { environmentId, input },
      { reportFailure: false },
    );
    return result._tag === "Success" ? result.value : null;
  },
  duck() {
    const preferences = appAtomRegistry.get(mobilePreferencesAtom);
    return !AsyncResult.isSuccess(preferences) || preferences.value.readAloudMusicMode !== "pause";
  },
  watchDuck(listener) {
    return appAtomRegistry.subscribe(
      mobilePreferencesAtom,
      (next) => {
        if (AsyncResult.isSuccess(next)) listener(next.value.readAloudMusicMode !== "pause");
      },
      { immediate: true },
    );
  },
});

export function phoneDisconnected(ref: ScopedThreadRef) {
  screen.disconnected(ref);
  media.disconnected(ref);
}

function useChannel(channel: typeof screen, ref: ScopedThreadRef) {
  const state = useSyncExternalStore(channel.subscribe, channel.getSnapshot, channel.getSnapshot);
  return sameThread(state.threadRef, ref) ? state : IDLE_SNAPSHOT;
}

export function usePhoneShare(ref: ScopedThreadRef) {
  const apps = useChannel(screen, ref);
  const audio = useChannel(media, ref);
  const state = apps.phase === "off" ? audio : apps;
  const start = useCallback((singleApp = false) => void screen.start(ref, singleApp), [ref]);
  const pickApp = useCallback(() => void screen.pick(ref), [ref]);
  const openSettings = useCallback(() => void screen.open(), []);
  const stop = useCallback(() => {
    void screen.stop(ref);
    void media.stop(ref);
  }, [ref]);

  return {
    assistant: audio.phase !== "off",
    screen: apps.phase !== "off" && apps.phase !== "needsAccessibility",
    startAutomatically: () => void screen.start(ref, false, undefined, true),
    stopScreen: () => void screen.stop(ref),
    stopAssistant: () => void media.stop(ref),
    startAssistant: (labels: AssistantLabels) => void media.start(ref, false, labels),
    phase: state.phase,
    singleApp: apps.singleApp,
    appPackage: apps.appPackage,
    appLabel: apps.appLabel,
    reconnecting: apps.phase === "reconnecting" || audio.phase === "reconnecting",
    active: audio.phase === "active" || apps.phase === "active" || apps.phase === "pickingApp",
    start,
    pickApp,
    openSettings,
    stop,
  };
}
