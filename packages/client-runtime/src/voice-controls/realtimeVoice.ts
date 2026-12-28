import { VOICE_AUDIO_PATH, type VoiceCallInput } from "@t3tools/contracts/voice";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import type { PreparedConnection } from "../connection/model.ts";
import { requestVoiceEnvironment } from "../voice-input/environment.ts";

export const getEnvironmentVoiceAudioUrl = Effect.fn("clientRuntime.realtimeVoice.audioUrl")(
  function* (prepared: PreparedConnection, input: VoiceCallInput) {
    let endpoint = prepared.httpBaseUrl;
    const { ticket } = yield* requestVoiceEnvironment({
      group: "auth",
      prepared,
      method: "POST",
      path: (urls) => {
        endpoint = urls.webSocketTicketFor({ params: { use: "media" } });
        return endpoint;
      },
      run: ({ client, headers }) =>
        client.webSocketTicketFor({ headers, params: { use: "media" } }),
    });
    const url = new URL(VOICE_AUDIO_PATH, endpoint);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("threadId", input.threadId);
    url.searchParams.set("callId", input.callId);
    url.searchParams.set("wsTicket", Redacted.value(ticket));
    return url.toString();
  },
);
