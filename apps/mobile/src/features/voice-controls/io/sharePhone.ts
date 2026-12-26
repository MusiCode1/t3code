import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { PhoneExchange, ScopedThreadRef } from "@t3tools/contracts";
import { useCallback, useSyncExternalStore } from "react";

import { uuidv4 } from "../../../lib/uuid";
import { appAtomRegistry } from "../../../state/atom-registry";
import { serverEnvironment } from "../../../state/server";
import {
  addPhoneShareChangedListener,
  androidVoiceOverlay,
  type OverlayPhoneShareState,
  type PhoneShareNativeState,
} from "./androidVoiceOverlay";
import { readVoiceTargetAccess } from "./sendVoiceTranscript";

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

function sameThread(a: ScopedThreadRef | null, b: ScopedThreadRef | null): boolean {
  return (
    a !== null && b !== null && a.environmentId === b.environmentId && a.threadId === b.threadId
  );
}

let currentState: PhoneShareSnapshot = IDLE_SNAPSHOT;
let activeLease: string | null = null;
let activeRun = 0;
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

function applyNativeState(nativeState: PhoneShareNativeState) {
  if (currentState.phase === "needsAccessibility") {
    if (nativeState.accessibilityEnabled) {
      publish(IDLE_SNAPSHOT);
    }
    return;
  }
  if (!activeLease) return;
  if (!nativeState.sharing || nativeState.lease !== activeLease) {
    activeLease = null;
    publish(IDLE_SNAPSHOT);
    return;
  }
  publish({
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

async function startPhoneShareInternal(ref: ScopedThreadRef, singleApp = false) {
  ensureNativeSubscription();
  const native = androidVoiceOverlay;
  if (!native?.startPhoneShare || !native.phoneShared || !native.phoneAction) return;
  const initial = readVoiceTargetAccess(ref);
  if (!initial.connected || !initial.authorized || !initial.connection) return;

  await stopPhoneShareInternal();
  const run = ++activeRun;
  const lease = uuidv4();
  const outcome = await native.startPhoneShare(lease, singleApp).catch(() => "unavailable");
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
    return;
  }
  if (outcome !== "started") return;

  activeLease = lease;
  publish({
    phase: singleApp ? "pickingApp" : "active",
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
        input: { kind, threadId, lease, ...(reply ? { reply } : {}) },
      },
      { reportFailure: false },
    );

  try {
    let result = await exchange("start");
    while (
      run === activeRun &&
      result._tag === "Success" &&
      result.value.state !== "closed" &&
      (await native.phoneShared(lease).catch(() => false))
    ) {
      const current = readVoiceTargetAccess(ref);
      if (!current.connected || !current.authorized || current.connection !== initial.connection) {
        break;
      }
      const request = result.value.request;
      if (request) {
        const response = await native.phoneAction(lease, request).catch(() => "Stopped");
        const reply = typeof response === "string" ? { message: response } : response;
        if (
          run !== activeRun ||
          !(await native.phoneShared(lease).catch(() => false)) ||
          readVoiceTargetAccess(ref).connection !== initial.connection
        ) {
          break;
        }
        result = await exchange("next", { id: request.id, ...reply });
      } else {
        result = await exchange("next");
      }
    }
  } finally {
    await native.stopPhoneShare?.(lease).catch(() => undefined);
    await exchange("stop").catch(() => undefined);
    if (run === activeRun) {
      activeLease = null;
      publish(IDLE_SNAPSHOT);
    }
  }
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
    phase: state.phase,
    singleApp: state.singleApp,
    appPackage: state.appPackage,
    appLabel: state.appLabel,
    active: state.phase === "active" || state.phase === "pickingApp",
    start,
    pickApp,
    openSettings,
    stop,
  };
}
