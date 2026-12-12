import { SPEECH_MAX_OPTIONS_BYTES } from "@t3tools/contracts";
import { MAX_SPEECH_BYTES } from "./SpeechService.ts";

export const MAX_VOICE_HTTP_BODY_BYTES = MAX_SPEECH_BYTES + SPEECH_MAX_OPTIONS_BYTES + 4;
