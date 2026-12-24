import { translatableMessage } from "@t3tools/client-runtime/errors";
import { VoiceTranscriptionError } from "@t3tools/client-runtime/voice-input";
import { msg } from "gt-react-native";

import { appAtomRegistry } from "../../../state/atom-registry";
import { localVoiceTranscriberAtom } from "../../voice-input/VoiceInputProvider";
import { voiceRouteAtom } from "../../voice-input/voiceDestination";

/** Uses the transcription choice in force now, which may differ from when it was recorded. */
export async function transcribeRecording(uri: string, signal: AbortSignal): Promise<string> {
  const route = appAtomRegistry.get(voiceRouteAtom);
  const transcriber = route ? route.transcriber : appAtomRegistry.get(localVoiceTranscriberAtom);
  if (!transcriber || transcriber === "checking")
    throw new VoiceTranscriptionError({
      code: "unavailable",
      ...translatableMessage(msg("Voice transcription is not available.")),
    });
  const prepared = await transcriber.prepare({ signal });
  return (await prepared.transcribe(uri, { signal })).trim();
}
