import type { ProviderAdapter } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import { codexVoiceEnabled } from "./core/codexVoice.ts";
import { readCodexVoiceFlag } from "./io/codexVoiceEnvironment.ts";

export const isCodexVoiceEnabled = Effect.map(readCodexVoiceFlag, codexVoiceEnabled);

export const withCodexVoice = (adapter: ProviderAdapter["Service"]) =>
  Effect.map(isCodexVoiceEnabled, (supportsRealtimeVoice) => ({
    ...adapter,
    supportsRealtimeVoice,
  }));
