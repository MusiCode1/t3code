import { CLOUD_TTS_TIMEOUT_MS } from "@t3tools/contracts";
import * as Redacted from "effect/Redacted";
import type { PreparedConnection } from "../connection/model.ts";
import { requestVoiceEnvironment } from "./environment.ts";

export const getCloudTtsConfiguration = (prepared: PreparedConnection) =>
  requestVoiceEnvironment({
    group: "cloudTts",
    prepared,
    method: "GET",
    path: (urls) => urls.configuration(),
    run: ({ client, headers }) => client.configuration({ headers }),
  });

export const updateCloudTtsConfiguration = (
  prepared: PreparedConnection,
  { voiceId, key }: { readonly voiceId?: string; readonly key?: string | null },
) =>
  requestVoiceEnvironment({
    group: "cloudTts",
    prepared,
    method: "POST",
    path: (urls) => urls.updateConfiguration(),
    run: ({ client, headers }) =>
      client.updateConfiguration({
        headers,
        payload: {
          ...(voiceId === undefined ? {} : { voiceId }),
          ...(key === undefined ? {} : { key: key === null ? null : Redacted.make(key) }),
        },
      }),
  });

export const synthesizeCloudTts = (
  prepared: PreparedConnection,
  text: string,
  canSend?: () => boolean,
) =>
  requestVoiceEnvironment({
    group: "cloudTts",
    prepared,
    method: "POST",
    timeoutMs: CLOUD_TTS_TIMEOUT_MS + 5_000,
    ...(canSend === undefined ? {} : { canSend }),
    path: (urls) => urls.synthesize(),
    run: ({ client, headers }) => client.synthesize({ headers, payload: { text } }),
  });
