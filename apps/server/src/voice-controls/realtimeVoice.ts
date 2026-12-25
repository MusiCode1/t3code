import type { ProviderAdapter } from "@t3tools/provider-core/server/ProviderAdapter";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import {
  enabledVoiceTransports,
  realtimeVoiceEnabled,
  type RealtimeVoiceDriver,
} from "./core/realtimeVoice.ts";

const readHost = Effect.all({
  environment: HostProcess.Environment,
  platform: HostProcess.Platform,
});

export const readVoiceTransports = Effect.map(readHost, enabledVoiceTransports);

export const isRealtimeVoiceEnabled = (driver: RealtimeVoiceDriver) =>
  Effect.map(readHost, (host) => realtimeVoiceEnabled(driver, host));

export const withRealtimeVoice =
  (driver: RealtimeVoiceDriver) => (adapter: ProviderAdapter["Service"]) =>
    Effect.map(isRealtimeVoiceEnabled(driver), (supportsRealtimeVoice) => ({
      ...adapter,
      supportsRealtimeVoice,
    }));
