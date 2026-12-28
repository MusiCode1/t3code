import { getMessages, msg } from "gt-react-native";
import { AudioModule, getRecordingPermissionsAsync } from "expo-audio";
import { File } from "expo-file-system";
import { ToastAndroid } from "react-native";
import { createVoiceRecorder } from "../../../native/voiceRecorder";
import type { VoiceInputSession } from "../../voice-input/voiceInputSession";
import { createVoiceRecordingPermission } from "../../voice-input/voiceRecordingPermission";
import type { createLazyVoiceRecorder } from "../../voice-input/lazyVoiceRecorder";
import { reserveRecordingFocus } from "./androidMediaButtons";
import { savedRecordings } from "./savedRecordingStore";

type Destination = ReturnType<Parameters<typeof createLazyVoiceRecorder>[0]["getDestination"]>;

export function createDictationRecorder(
  options: Parameters<typeof createVoiceRecorder>[0],
  session: () => VoiceInputSession,
  hasRoute: () => boolean,
) {
  // An MPEG-4 file is unreadable until the recorder closes it; ADTS stays playable if the app dies.
  const SAVED_RECORDING_OPTIONS = {
    ...options,
    extension: ".aac",
    outputFormat: "aac_adts" as const,
    directory: "document" as const,
  };

  const permission = createVoiceRecordingPermission(() => {
    const current = session();
    if (!current.allowsBackground()) void current.controller.appMovedToBackground();
  });
  let cancelReservation: (() => void) | undefined;
  return {
    recorder: {
      focusDenied: () => {
        void getMessages().then((m) =>
          ToastAndroid.show(m(msg("Could not pause music during recording.")), ToastAndroid.SHORT),
        );
      },
      getDestination: (): Destination => {
        if (!session().getSnapshot().rawAudio && !hasRoute()) return "local";
        return session().supportsOverlayRecording() ? "overlay-environment" : "environment";
      },
      create: (destination: Destination) => {
        if (destination === "local") return createVoiceRecorder(options);
        const recorder = new AudioModule.AudioRecorder(
          destination === "overlay-environment" ? SAVED_RECORDING_OPTIONS : options,
        );
        if (destination === "overlay-environment") {
          const overlayRecorder = recorder as typeof recorder & {
            setVoiceOverlayEligible?(eligible: boolean): void;
          };
          overlayRecorder.setVoiceOverlayEligible?.(true);
        }
        return recorder;
      },
    },
    requestPermission: () =>
      session().allowsBackground()
        ? getRecordingPermissionsAsync()
        : permission.requestPermission(),
    reserveFocus() {
      cancelReservation = reserveRecordingFocus();
    },
    releaseFocus() {
      cancelReservation?.();
      cancelReservation = undefined;
    },
    deleteRecording(uri: string) {
      if (!savedRecordings.owns(uri)) new File(uri).delete();
    },
    dispose() {
      cancelReservation?.();
      permission.dispose();
    },
  };
}
