import { useAtomValue } from "@effect/atom-react";
import { msg, useGT, useMessages } from "gt-react-native";
import { useEffect, useEffectEvent, useState } from "react";
import { View } from "react-native";

import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListSection } from "../../../components/ui/ListSection";
import { saveMobilePreferences } from "../../../state/preferences";
import { useAtomCommand } from "../../../state/use-atom-command";
import { PRIMARY_BUTTONS, type PrimaryButton } from "../core/primaryButton";
import { subscribeAppActive } from "../../../lib/appState";
import {
  buttonRoute,
  claimMediaButtons,
  mediaButtonsAvailable,
  playButtonCue,
} from "../io/androidMediaButtons";
import { androidVoiceOverlay } from "../io/androidVoiceOverlay";
import { primaryButtonAtom } from "./primaryButtonPreference";

const NO_PRESS_HINT_MS = 10_000;

const BUTTON_NAMES: Record<PrimaryButton, string> = {
  playPause: msg("Play or pause button"),
  next: msg("Next track button"),
  previous: msg("Previous track button"),
  fastForward: msg("Fast forward button"),
  rewind: msg("Rewind button"),
  stop: msg("Stop button"),
  record: msg("Record button"),
};

export function PrimaryButtonSettings() {
  const gt = useGT();
  const m = useMessages();
  const button = useAtomValue(primaryButtonAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const [phase, setPhase] = useState<"idle" | "listening" | "silent">("idle");
  const [route, setRoute] = useState<Awaited<ReturnType<typeof buttonRoute>>>("basic");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Android grants can change in Settings while this screen is backgrounded
  useEffect(() => {
    const refresh = () => void buttonRoute().then(setRoute);
    refresh();
    return subscribeAppActive(refresh);
  }, []);
  const listening = phase !== "idle";

  const choose = useEffectEvent((primaryVoiceButton: PrimaryButton) => {
    playButtonCue("on");
    setPhase("idle");
    void savePreferences({ primaryVoiceButton });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to hardware buttons only while the user is choosing one
  useEffect(() => {
    if (!listening) return;
    const { release } = claimMediaButtons(PRIMARY_BUTTONS, (pressed) => choose(pressed));
    const timer = setTimeout(() => setPhase("silent"), NO_PRESS_HINT_MS);
    return () => {
      clearTimeout(timer);
      release();
    };
  }, [listening]);

  if (!mediaButtonsAvailable) return null;
  return (
    <View className="px-5 pt-3">
      <ListSection
        footer={gt`In read aloud, press once to record and again to send. In a live call, press to mute or unmute.`}
      >
        {listening ? (
          <ListActionRow
            label={gt`Press the button now`}
            description={
              phase === "silent"
                ? gt`No press has arrived. Check that the device is connected, or try another button. Tap here to cancel.`
                : gt`Use your headset, remote, or car. Tap here to cancel.`
            }
            onPress={() => setPhase("idle")}
          />
        ) : (
          <ListActionRow
            label={gt`Primary button`}
            description={
              button ? m(BUTTON_NAMES[button]) : gt`Choose a button on your headset, remote, or car`
            }
            onPress={() => setPhase("listening")}
          />
        )}
        {button && !listening ? (
          <ListActionRow
            label={gt`Recording button during music`}
            description={
              route === "full"
                ? gt`Full access. Android can send T3 the recording button even with the screen off.`
                : route === "screen"
                  ? gt`Screen on only. Accessibility can catch the recording button on compatible remotes.`
                  : gt`Basic access. Music may take the button. Enable T3 in Accessibility to detect key presses while the screen is on.`
            }
            onPress={() => void androidVoiceOverlay?.openAccessibilitySettings?.()}
          />
        ) : null}
        {button && !listening ? (
          <ListActionRow
            label={gt`Remove primary button`}
            tone="danger"
            onPress={() => void savePreferences({ primaryVoiceButton: null })}
          />
        ) : null}
      </ListSection>
    </View>
  );
}
