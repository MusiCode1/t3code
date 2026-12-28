import { useAtomValue } from "@effect/atom-react";
import { useEffect, useEffectEvent, useRef } from "react";
import { AppState } from "react-native";

import { useAppActive } from "../../../lib/appState";
import { decidePrimaryPress } from "@t3tools/client-runtime/voice-controls/primaryButton";
import type {
  VoiceControlState,
  VoiceEvent,
} from "@t3tools/client-runtime/voice-controls/voiceControls";
import { claimMediaButtons, mediaButtonsAvailable, playButtonCue } from "../io/androidMediaButtons";
import { primaryButtonAtom } from "./primaryButtonPreference";

/** Returns whether a primary button is set, so the overlay can keep background recording possible. */
export function usePrimaryButton(input: {
  readonly state: VoiceControlState;
  readonly canBackground: () => boolean;
  readonly dispatch: (event: VoiceEvent) => void;
}): boolean {
  const { state } = input;
  const button = useAtomValue(primaryButtonAtom);
  const configured = mediaButtonsAvailable && button !== null;
  const listening = configured && (state.recording || (state.permitted && state.mode !== "write"));
  const active = useAppActive();
  const ready =
    (state.recording || state.mode === "read") &&
    decidePrimaryPress(state, active || input.canBackground()).kind === "run";
  const transitioning = state.mode === "read" && !state.recording && state.recordingBusy;
  const claim = useRef<ReturnType<typeof claimMediaButtons> | null>(null);
  const awaitingRecording = useRef(false);

  const onPress = useEffectEvent(() => {
    const canOpenMicrophone = AppState.currentState === "active" || input.canBackground();
    const decision = decidePrimaryPress(state, canOpenMicrophone);
    if (decision.kind === "rejected") {
      playButtonCue("rejected");
      return;
    }
    if (decision.action === "mute") playButtonCue(state.muted ? "on" : "off");
    else if (state.recording) playButtonCue("off");
    else awaitingRecording.current = true;
    input.dispatch({ type: "control", action: decision.action });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- claims the hardware button only while a voice mode can use it
  useEffect(() => {
    if (!listening || button === null) return;
    const current = claimMediaButtons([button], () => onPress());
    claim.current = current;
    return () => {
      claim.current = null;
      current.release();
    };
  }, [listening, button]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- update the Android filter without releasing the media session between presses
  useEffect(() => {
    if (listening && button) claim.current?.setRecordingReady(ready, transitioning);
  }, [listening, button, ready, transitioning]);

  const { recording, recordingBusy } = state;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the start sound must follow the microphone actually opening
  useEffect(() => {
    if (!awaitingRecording.current || (!recording && recordingBusy)) return;
    awaitingRecording.current = false;
    playButtonCue(recording ? "on" : "rejected");
  }, [recording, recordingBusy]);

  return configured;
}
