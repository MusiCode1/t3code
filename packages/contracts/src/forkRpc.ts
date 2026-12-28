import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { EnvironmentAuthorizationError } from "./auth.ts";
import { PreviewListInput, PreviewRemoteUnavailableError, RemotePreviewTab } from "./preview.ts";
import {
  VoiceCallEvent,
  VoiceCallInput,
  VoiceOperationError,
  VoiceStartInput,
  VoiceStartResult,
} from "./voice.ts";
import { PhoneExchange, PhoneDelivery } from "./phoneControl.ts";

export const remoteTabsMethods = {
  previewRemoteTabs: "preview.remoteTabs",
} as const;

const WsPreviewRemoteTabsRpc = Rpc.make(remoteTabsMethods.previewRemoteTabs, {
  payload: PreviewListInput,
  success: Schema.Array(RemotePreviewTab),
  error: Schema.Union([PreviewRemoteUnavailableError, EnvironmentAuthorizationError]),
});

export const remoteTabsRpcs = [WsPreviewRemoteTabsRpc] as const;

export const voiceMethods = {
  voiceStart: "voice.start",
  voiceStop: "voice.stop",
  voiceSubscribe: "voice.subscribe",
} as const;

const voiceError = Schema.Union([VoiceOperationError, EnvironmentAuthorizationError]);

const WsVoiceStartRpc = Rpc.make(voiceMethods.voiceStart, {
  payload: VoiceStartInput,
  success: VoiceStartResult,
  error: voiceError,
});

const WsVoiceStopRpc = Rpc.make(voiceMethods.voiceStop, {
  payload: VoiceCallInput,
  success: Schema.Void,
  error: voiceError,
});

const WsVoiceSubscribeRpc = Rpc.make(voiceMethods.voiceSubscribe, {
  payload: VoiceCallInput,
  success: VoiceCallEvent,
  error: voiceError,
  stream: true,
});

export const voiceRpcs = [WsVoiceStartRpc, WsVoiceStopRpc, WsVoiceSubscribeRpc] as const;

export const phoneMethods = {
  phoneExchange: "phone.exchange",
} as const;

const WsPhoneExchangeRpc = Rpc.make(phoneMethods.phoneExchange, {
  payload: PhoneExchange,
  success: PhoneDelivery,
  error: EnvironmentAuthorizationError,
});

export const phoneRpcs = [WsPhoneExchangeRpc] as const;
