import type { VoiceTransport } from "@t3tools/contracts/voice";

/** Providers with a live voice mode, each behind its own opt-in flag. */
const PROVIDERS = {
  codex: { flag: "T3CODE_EXPERIMENTAL_CODEX_VOICE", transport: "webrtc", windows: true },
  antigravity: { flag: "T3CODE_EXPERIMENTAL_AGY_LIVE", transport: "pcm", windows: false },
} as const satisfies Record<
  string,
  { readonly flag: string; readonly transport: VoiceTransport; readonly windows: boolean }
>;

export type RealtimeVoiceDriver = keyof typeof PROVIDERS;

export interface VoiceHost {
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly platform: string;
}

export const realtimeVoiceEnabled = (driver: RealtimeVoiceDriver, host: VoiceHost) =>
  host.environment[PROVIDERS[driver].flag] === "1" &&
  (host.platform !== "win32" || PROVIDERS[driver].windows);

/** The transport of every provider this server offers voice for. */
export const enabledVoiceTransports = (
  host: VoiceHost,
): Partial<Record<RealtimeVoiceDriver, VoiceTransport>> => ({
  ...(realtimeVoiceEnabled("codex", host) ? { codex: PROVIDERS.codex.transport } : {}),
  ...(realtimeVoiceEnabled("antigravity", host)
    ? { antigravity: PROVIDERS.antigravity.transport }
    : {}),
});
