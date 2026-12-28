import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { PhoneExchange } from "@t3tools/contracts/phoneControl";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useCallback, useSyncExternalStore } from "react";

import { phoneRecovery, sameThread } from "@t3tools/client-runtime/voice-controls/phoneShare";
import { uuidv4 } from "../../../lib/uuid";
import { appAtomRegistry } from "../../../state/atom-registry";
import { mobilePreferencesAtom } from "../../../state/preferences";
import { serverEnvironment } from "../../../state/server";
import {
  addPhoneShareChangedListener,
  androidVoiceOverlay,
  type OverlayPhoneShareState,
  type PhoneShareNativeState,
} from "./androidVoiceOverlay";
import { readVoiceTargetAccess } from "./sendVoiceTranscript";

interface AssistantLabels {
  title: string;
  stop: string;
  phrase: string;
  namedPhrase: string;
  failed: () => void;
}

export interface PhoneShareSnapshot {
  readonly phase: OverlayPhoneShareState;
  readonly threadRef: ScopedThreadRef | null;
  readonly singleApp: boolean;
  readonly appPackage: string | null;
  readonly appLabel: string | null;
}

const IDLE_SNAPSHOT: PhoneShareSnapshot = {
  phase: "off",
  threadRef: null,
  singleApp: false,
  appPackage: null,
  appLabel: null,
};

function createShareChannel(isAssistant: boolean) {
  let currentState: PhoneShareSnapshot = IDLE_SNAPSHOT;
  let activeLease: string | null = null;
  let activeRun = 0;
  let connectionEpoch = 0;
  let nativeSubscribed = false;
  const listeners = new Set<() => void>();

  function publish(next: PhoneShareSnapshot) {
    if (
      currentState.phase === next.phase &&
      sameThread(currentState.threadRef, next.threadRef) &&
      (currentState.threadRef === null) === (next.threadRef === null) &&
      currentState.singleApp === next.singleApp &&
      currentState.appPackage === next.appPackage &&
      currentState.appLabel === next.appLabel
    ) {
      return;
    }
    currentState = next;
    for (const listener of listeners) listener();
  }

  function readChannel(state: PhoneShareNativeState) {
    return isAssistant
      ? {
          ...state,
          sharing: !!state.assistantLease,
          lease: state.assistantLease,
          singleApp: false,
          appPackage: null,
          appLabel: null,
        }
      : state;
  }

  function applyNativeState(event: PhoneShareNativeState) {
    const nativeState = readChannel(event);
    if (currentState.phase === "needsAccessibility") {
      if (nativeState.accessibilityEnabled) {
        publish(IDLE_SNAPSHOT);
      }
      return;
    }
    if (!activeLease) return;
    if (!nativeState.sharing || nativeState.lease !== activeLease) {
      void stopPhoneShareInternal();
      return;
    }
    if (currentState.phase === "reconnecting") return;
    publish({
      ...currentState,
      phase: nativeState.singleApp && !nativeState.appPackage ? "pickingApp" : "active",
      threadRef: currentState.threadRef,
      singleApp: nativeState.singleApp,
      appPackage: nativeState.appPackage,
      appLabel: nativeState.appLabel,
    });
  }

  function ensureNativeSubscription() {
    if (nativeSubscribed) return;
    nativeSubscribed = true;
    addPhoneShareChangedListener(applyNativeState);
  }

  async function stopPhoneShareInternal(ref?: ScopedThreadRef) {
    if (ref && currentState.threadRef && !sameThread(currentState.threadRef, ref)) return;
    const lease = activeLease;
    const owner = currentState.threadRef;
    activeRun++;
    activeLease = null;
    publish(IDLE_SNAPSHOT);
    if (lease) {
      await androidVoiceOverlay?.stopPhoneShare?.(lease).catch(() => undefined);
      if (owner) {
        await runAtomCommand(
          appAtomRegistry,
          serverEnvironment.exchangePhone,
          {
            environmentId: owner.environmentId,
            input: {
              kind: "stop",
              threadId: owner.threadId,
              lease,
              ...(isAssistant ? { assistant: true } : {}),
            },
          },
          { reportFailure: false },
        ).catch(() => undefined);
      }
    }
  }

  async function startPhoneShareInternal(
    ref: ScopedThreadRef,
    singleApp = false,
    assistant?: AssistantLabels,
    automatic = false,
  ): Promise<void> {
    if (automatic && activeLease && sameThread(currentState.threadRef, ref)) return;
    ensureNativeSubscription();
    const native = androidVoiceOverlay;
    if (!native?.startPhoneShare || !native.phoneShared || !native.phoneAction) return;
    const initial = readVoiceTargetAccess(ref);
    if (!initial.connected || !initial.authorized || !initial.connection) return;

    const other = isAssistant ? screen : media;
    const previous = other.getSnapshot().threadRef;
    const stopping = Promise.all([
      stopPhoneShareInternal(),
      previous && !sameThread(previous, ref) ? other.stop() : undefined,
    ]);
    const run = activeRun;
    await stopping;
    if (run !== activeRun) return;
    const lease = uuidv4();
    const preferences = appAtomRegistry.get(mobilePreferencesAtom);
    let duck =
      !AsyncResult.isSuccess(preferences) || preferences.value.readAloudMusicMode !== "pause";
    const outcome = assistant
      ? (await native
          .shareAssistant?.(
            lease,
            assistant.title,
            assistant.stop,
            assistant.phrase,
            assistant.namedPhrase,
            duck,
          )
          .catch(() => false))
        ? "started"
        : "unavailable"
      : await native.startPhoneShare(lease, singleApp).catch(() => "unavailable");
    if (run !== activeRun) {
      if (outcome === "started") await native.stopPhoneShare?.(lease).catch(() => undefined);
      return;
    }
    if (outcome === "needs_accessibility") {
      publish({
        phase: "needsAccessibility",
        threadRef: ref,
        singleApp,
        appPackage: null,
        appLabel: null,
      });
      if (!automatic) await openAccessibilitySettingsInternal();
      return;
    }
    if (outcome !== "started") {
      assistant?.failed();
      return;
    }

    activeLease = lease;
    publish({
      phase: "reconnecting",
      threadRef: ref,
      singleApp,
      appPackage: null,
      appLabel: null,
    });

    const { environmentId, threadId } = ref;
    const exchange = (kind: PhoneExchange["kind"], reply?: PhoneExchange["reply"]) =>
      runAtomCommand(
        appAtomRegistry,
        serverEnvironment.exchangePhone,
        {
          environmentId,
          input: {
            kind,
            threadId,
            lease,
            ...(assistant ? { assistant: true } : {}),
            ...(reply ? { reply } : {}),
          },
        },
        { reportFailure: false },
      );

    let accepted = false;
    const valid = () => run === activeRun && activeLease === lease;
    const unsubscribeMusic = assistant
      ? appAtomRegistry.subscribe(
          mobilePreferencesAtom,
          (next) => {
            if (!valid() || !AsyncResult.isSuccess(next)) return;
            const updated = next.value.readAloudMusicMode !== "pause";
            if (updated === duck) return;
            duck = updated;
            void native.setAnnouncementDucking?.(lease, updated).catch(() => undefined);
          },
          { immediate: true },
        )
      : undefined;
    try {
      while (valid()) {
        const epoch = connectionEpoch;
        const connection = readVoiceTargetAccess(ref).connection;
        const online = () => {
          const access = readVoiceTargetAccess(ref);
          return (
            valid() &&
            connection !== null &&
            connectionEpoch === epoch &&
            access.connected &&
            access.authorized &&
            access.connection === connection
          );
        };
        if (online()) {
          if (assistant && accepted) {
            if (!native.invalidateReplies) return;
            if (
              !(await native.invalidateReplies(lease).then(
                () => true,
                () => false,
              ))
            )
              return;
            if (!valid()) return;
          }
          let result = await exchange("start");
          while (valid() && result._tag === "Success") {
            if (result.value.state === "closed") return;
            if (!(await native.phoneShared(lease).catch(() => false))) return;
            if (!online()) break;
            if (currentState.phase === "reconnecting") {
              const event = await native.phoneShareState?.().catch(() => null);
              const state = event && readChannel(event);
              if (!state?.sharing || state.lease !== lease) return;
              if (!online()) break;
              accepted = true;
              publish({
                ...currentState,
                phase: state.singleApp && !state.appPackage ? "pickingApp" : "active",
                appPackage: state.appPackage,
                appLabel: state.appLabel,
              });
            }
            const request = result.value.request;
            if (request) {
              const response = await native.phoneAction(lease, request).catch(() => "Stopped");
              if (!(await native.phoneShared(lease).catch(() => false))) return;
              if (!online()) break;
              const reply = typeof response === "string" ? { message: response } : response;
              result = await exchange("next", { id: request.id, ...reply });
            } else {
              result = await exchange("next");
            }
          }
        }
        if (!valid() || !accepted) return;
        if (assistant) await native.invalidateReplies?.(lease).catch(() => undefined);
        if (!valid()) return;
        publish({ ...currentState, phase: "reconnecting" });
        // Keep the native lease (including any single-app restriction), never replay a pending action.
        for (;;) {
          await new Promise<void>((resolve) => setTimeout(resolve, 1500));
          if (!valid()) return;
          const leaseValid = await native.phoneShared(lease).catch(() => false);
          const access = readVoiceTargetAccess(ref);
          const recovery = phoneRecovery({
            owner: currentState.threadRef,
            target: ref,
            previouslyActive: accepted,
            leaseValid,
            connected: access.connected && access.connection !== null,
            authorized: access.authorized,
            stopped: !valid(),
          });
          if (recovery === "stop") return;
          if (recovery === "restore") break;
        }
      }
    } finally {
      unsubscribeMusic?.();
      if (valid()) {
        activeLease = null;
        publish(IDLE_SNAPSHOT);
      }
      await native.stopPhoneShare?.(lease).catch(() => undefined);
      await exchange("stop").catch(() => undefined);
    }
  }

  function disconnected(ref: ScopedThreadRef) {
    if (!activeLease || !sameThread(currentState.threadRef, ref)) return;
    connectionEpoch++;
    if (isAssistant)
      void androidVoiceOverlay?.invalidateReplies?.(activeLease).catch(() => undefined);
    publish({ ...currentState, phase: "reconnecting" });
  }

  async function pickPhoneShareAppInternal(ref: ScopedThreadRef) {
    const lease = activeLease;
    if (!lease || !sameThread(currentState.threadRef, ref)) return;
    const picked = await androidVoiceOverlay?.pickPhoneShareApp?.(lease).catch(() => false);
    if (picked) {
      const state = await androidVoiceOverlay?.phoneShareState?.().catch(() => null);
      if (state) applyNativeState(state);
    }
  }

  async function openAccessibilitySettingsInternal() {
    ensureNativeSubscription();
    await androidVoiceOverlay?.openAccessibilitySettings?.().catch(() => false);
  }

  function subscribe(listener: () => void) {
    ensureNativeSubscription();
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function getSnapshot(): PhoneShareSnapshot {
    return currentState;
  }

  return {
    subscribe,
    getSnapshot,
    disconnected,
    start: startPhoneShareInternal,
    stop: stopPhoneShareInternal,
    pick: pickPhoneShareAppInternal,
    open: openAccessibilitySettingsInternal,
  };
}

const screen = createShareChannel(false);
const media = createShareChannel(true);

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
