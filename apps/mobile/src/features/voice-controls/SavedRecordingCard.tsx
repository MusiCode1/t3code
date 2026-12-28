import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import type { SavedRecording } from "./core/savedRecording";
import { formatLiveDuration } from "@t3tools/client-runtime/voice-controls/voiceControls";
import { playSavedRecording } from "./io/playSavedRecording";

export function SavedRecordingCard(props: {
  readonly recording: SavedRecording;
  readonly failure: string | undefined;
  readonly canSend: boolean;
  readonly send: () => void;
  readonly remove: () => void;
  readonly suspendReading: () => Promise<boolean>;
  readonly resumeReading: () => void;
}) {
  const gt = useGT();
  const { recording, resumeReading } = props;
  const [playing, setPlaying] = useState(false);
  const stop = useRef<(() => void) | null>(null);
  const mounted = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the native player must not outlive the card that stops it
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stop.current?.();
    };
  }, []);
  const play = async () => {
    setPlaying(true);
    await props.suspendReading();
    const ended = () => {
      stop.current = null;
      resumeReading();
      if (mounted.current) setPlaying(false);
    };
    if (mounted.current) stop.current = playSavedRecording(recording.uri, ended);
    else ended();
  };
  return (
    <View className="gap-2 rounded-lg border border-separator px-3 py-2">
      <AppText accessibilityLiveRegion="polite" className="text-center text-sm font-semibold">
        {gt`Recording saved`}
        {` · ${formatLiveDuration(0, recording.durationMs)}`}
      </AppText>
      {props.failure ? (
        <AppText accessibilityRole="alert" className="text-center text-sm">
          {props.failure}
        </AppText>
      ) : null}
      <View className="flex-row flex-wrap justify-center gap-2">
        <Button
          label={gt({ context: "verb, send a voice recording" })`Send`}
          disabled={!props.canSend || playing}
          onPress={props.send}
        />
        <Button
          label={playing ? gt`Stop` : gt`Play`}
          tone="secondary"
          onPress={() => {
            if (playing) stop.current?.();
            else void play();
          }}
        />
        <Button
          label={gt({ context: "verb, delete a voice recording" })`Delete`}
          tone="text"
          disabled={playing}
          onPress={() =>
            Dialog.confirm({
              title: gt`Delete this recording?`,
              message: gt`It has not been sent and cannot be recovered.`,
              confirmText: gt({ context: "verb, delete a voice recording" })`Delete`,
              destructive: true,
              onConfirm: props.remove,
            })
          }
        />
      </View>
    </View>
  );
}
