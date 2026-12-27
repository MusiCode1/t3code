import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { sameAssistantTarget } from "../assistant/assistantTarget";

let playbackTarget: ScopedThreadRef | null = null;

export function setOverlayPlaybackTarget(ref: ScopedThreadRef) {
  playbackTarget = ref;
}

export function clearOverlayPlaybackTarget(ref: ScopedThreadRef) {
  if (sameAssistantTarget(playbackTarget, ref)) playbackTarget = null;
}

export function overlayPlaybackAllowed(ref: ScopedThreadRef) {
  return sameAssistantTarget(playbackTarget, ref);
}

export function readOverlayPlaybackTarget() {
  return playbackTarget;
}
