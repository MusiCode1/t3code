import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { AppState } from "react-native";
import { appAtomRegistry } from "../../../state/atom-registry";
import { androidVoiceOverlay, liveClockNow } from "../io/androidVoiceOverlay";
import { sameAssistantTarget } from "./assistantTarget";

export type AssistantMode = "live" | "read" | "resume";
export type AssistantRequest = {
  readonly ref: ScopedThreadRef;
  readonly mode: AssistantMode;
  readonly surface?: boolean;
  readonly wakeWord?: string | undefined;
  readonly skipAppAccess?: boolean;
  readonly external?: ExternalLaunch | undefined;
};

export class ExternalLaunch {
  private readonly until: number;
  private readonly listener: { remove(): void };
  private readonly timer: ReturnType<typeof setTimeout>;
  private closed = false;
  abort?: () => void;
  readonly mode: "record" | "live";
  private readonly report: () => void;
  constructor(
    mode: "record" | "live",
    deadline: number,
    report: () => void,
    readonly surfaceId?: number,
    readonly recordingId?: string,
  ) {
    this.mode = mode;
    this.report = report;
    this.until = deadline;
    this.listener = AppState.addEventListener("change", (state) => {
      if (!this.surfaceId && state === "background") this.finish(false);
    });
    this.timer = setTimeout(() => this.finish(false), Math.max(0, deadline - liveClockNow()));
  }
  valid() {
    return (
      !this.closed &&
      liveClockNow() < this.until &&
      (this.surfaceId
        ? androidVoiceOverlay?.instantCurrent(this.surfaceId) === true
        : AppState.currentState === "active")
    );
  }
  finish(success: boolean, silent = false) {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.listener.remove();
    if (this.surfaceId) void androidVoiceOverlay?.instantDone(this.surfaceId, !success);
    else void androidVoiceOverlay?.finishExternal?.(this.until);
    if (!success) {
      this.abort?.();
      if (!silent) this.report();
    }
  }
}

const assistantRequestAtom = Atom.make<AssistantRequest | null>(null).pipe(Atom.keepAlive);
const assistantPinAtom = Atom.make<ScopedThreadRef | null>(null).pipe(Atom.keepAlive);
let pinRevision = 0;
let foregroundVoice: { ref: ScopedThreadRef; record: () => boolean } | null = null;

export const useAssistantPin = () => useAtomValue(assistantPinAtom);
export const useAssistantRequest = () => useAtomValue(assistantRequestAtom);

export async function loadAssistantPin() {
  const revision = pinRevision;
  try {
    const raw = await androidVoiceOverlay?.getAssistantPin?.();
    if (revision !== pinRevision) return;
    if (!raw) {
      appAtomRegistry.set(assistantPinAtom, null);
      return;
    }
    const pin = JSON.parse(raw) as ScopedThreadRef;
    if (typeof pin.environmentId === "string" && typeof pin.threadId === "string") {
      appAtomRegistry.set(assistantPinAtom, pin);
    }
  } catch {
    // Keep the existing selection if storage cannot be read.
  }
}

export async function saveAssistantPin(pin: ScopedThreadRef | null) {
  const revision = ++pinRevision;
  try {
    await androidVoiceOverlay?.setAssistantPin?.(
      pin ? JSON.stringify({ environmentId: pin.environmentId, threadId: pin.threadId }) : null,
    );
    if (revision === pinRevision) appAtomRegistry.set(assistantPinAtom, pin);
  } catch {
    // The existing selection remains usable if storage failed.
  }
}

export function registerForegroundVoice(ref: ScopedThreadRef, record: () => boolean) {
  const owner = { ref, record };
  foregroundVoice = owner;
  return () => {
    if (foregroundVoice === owner) foregroundVoice = null;
  };
}

export function readForegroundVoice() {
  return foregroundVoice?.ref ?? null;
}

export function recordInForegroundVoice() {
  return AppState.currentState === "active" && foregroundVoice?.record() === true;
}

export function requestAssistantVoice(request: AssistantRequest) {
  appAtomRegistry.set(assistantRequestAtom, request);
  setTimeout(() => {
    if (appAtomRegistry.get(assistantRequestAtom) === request) {
      appAtomRegistry.set(assistantRequestAtom, null);
      request.external?.finish(false);
    }
  }, 15_000);
}

export function cancelAssistantVoice(id: number) {
  const request = appAtomRegistry.get(assistantRequestAtom);
  if (request?.external?.surfaceId !== id) return;
  appAtomRegistry.set(assistantRequestAtom, null);
  request.external.finish(false, true);
}

export function takeAssistantVoice(request: AssistantRequest, ref: ScopedThreadRef) {
  if (
    appAtomRegistry.get(assistantRequestAtom) !== request ||
    (request.external && !request.external.valid()) ||
    !sameAssistantTarget(request.ref, ref) ||
    (!request.external?.surfaceId && AppState.currentState !== "active")
  ) {
    return false;
  }
  appAtomRegistry.set(assistantRequestAtom, null);
  return true;
}
