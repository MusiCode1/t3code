import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { VoiceInputSession } from "../../voice-input/voiceInputSession";
import { claimMediaButtons } from "../io/androidMediaButtons";
import { primaryButtonAtom } from "./primaryButtonPreference";
import type { PrimaryButton } from "@t3tools/client-runtime/voice-controls/primaryButton";

export function observeDictationButton(
  session: VoiceInputSession,
  registry: AtomRegistry.AtomRegistry,
) {
  let button: PrimaryButton | null = null;
  let claim: ReturnType<typeof claimMediaButtons> | undefined;
  const update = () => {
    const next =
      session.getSnapshot().state.phase === "recording" && !session.supportsOverlayRecording()
        ? registry.get(primaryButtonAtom)
        : null;
    if (next === button) return;
    button = next;
    claim?.release();
    claim = undefined;
    if (!next) return;
    claim = claimMediaButtons([next], () => {
      if (
        session.controller.currentState.phase === "recording" &&
        !session.supportsOverlayRecording()
      ) {
        void session.controller.stop();
      }
    });
    claim.setRecordingReady(true);
  };
  const unsubscribe = session.subscribe(update);
  const preference = registry.subscribe(primaryButtonAtom, update);
  return () => {
    unsubscribe();
    preference();
    claim?.release();
  };
}
