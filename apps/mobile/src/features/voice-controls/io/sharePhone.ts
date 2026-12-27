import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { PhoneExchange, ScopedThreadRef } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useCallback, useSyncExternalStore } from "react";

import { phoneRecovery, sameThread } from "../core/phoneShare";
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
  failed: () => void;
}

export interface PhoneShareSnapshot {
  readonly assistant?: boolean;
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

let currentState: PhoneShareSnapshot = IDLE_SNAPSHOT;
let activeLease: string | null = null;
let activeRun = 0;
let connectionEpoch = 0;
let nativeSubscribed = false;
const listeners = new Set<() => void>();

function publish(next: PhoneShareSnapshot) {
  if (
    currentState.assistant === next.assistant &&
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

function applyNativeState(nativeState: PhoneShareNativeState) {
  if (currentState.phase === "needsAccessibility") {
    if (nativeState.accessibilityEnabled) {
      publish(IDLE_SNAPSHOT);
    }
    return;
  }
  if (!activeLease) return;
  if (!nativeState.sharing || nativeState.lease !== activeLease) {
    activeRun++;
    activeLease = null;
    publish(IDLE_SNAPSHOT);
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
          input: { kind: "stop", threadId: owner.threadId, lease },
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
) {
  ensureNativeSubscription();
  const native = androidVoiceOverlay;
  if (!native?.startPhoneShare || !native.phoneShared || !native.phoneAction) return;
  const initial = readVoiceTargetAccess(ref);
  if (!initial.connected || !initial.authorized || !initial.connection) return;

  const stopping = stopPhoneShareInternal();
  const run = activeRun;
  await stopping;
  if (run !== activeRun) return;
  const lease = uuidv4();
  const preferences = appAtomRegistry.get(mobilePreferencesAtom);
  const duck =
    !AsyncResult.isSuccess(preferences) || preferences.value.readAloudMusicMode !== "pause";
  const outcome = assistant
    ? (await native
        .shareAssistant?.(lease, assistant.title, assistant.stop, assistant.phrase, duck)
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
    await openAccessibilitySettingsInternal();
    return;
  }
  if (outcome !== "started") {
    assistant?.failed();
    return;
  }

  activeLease = lease;
  publish({
    phase: "reconnecting",
    assistant: !!assistant,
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
        let result = await exchange("start");
        while (valid() && result._tag === "Success") {
          if (result.value.state === "closed") return;
          if (!(await native.phoneShared(lease).catch(() => false))) return;
          if (!online()) break;
          if (currentState.phase === "reconnecting") {
            const state = await native.phoneShareState?.().catch(() => null);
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
    if (valid()) {
      activeLease = null;
      publish(IDLE_SNAPSHOT);
    }
    await native.stopPhoneShare?.(lease).catch(() => undefined);
    await exchange("stop").catch(() => undefined);
  }
}

export function phoneDisconnected(ref: ScopedThreadRef) {
  if (!activeLease || !sameThread(currentState.threadRef, ref)) return;
  connectionEpoch++;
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

export function usePhoneShare(ref: ScopedThreadRef) {
  const global = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const owned = sameThread(global.threadRef, ref);
  const state = owned ? global : IDLE_SNAPSHOT;

  const start = useCallback(
    (singleApp = false) => void startPhoneShareInternal(ref, singleApp),
    [ref],
  );
  const pickApp = useCallback(() => void pickPhoneShareAppInternal(ref), [ref]);
  const openSettings = useCallback(() => void openAccessibilitySettingsInternal(), []);
  const stop = useCallback(() => void stopPhoneShareInternal(ref), [ref]);

  return {
    assistant: state.assistant,
    startAssistant: (labels: AssistantLabels) => void startPhoneShareInternal(ref, false, labels),
    phase: state.phase,
    singleApp: state.singleApp,
    appPackage: state.appPackage,
    appLabel: state.appLabel,
    reconnecting: state.phase === "reconnecting",
    active: state.phase === "active" || state.phase === "pickingApp",
    start,
    pickApp,
    openSettings,
    stop,
  };
}
