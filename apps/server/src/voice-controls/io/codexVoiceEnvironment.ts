import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

export const readCodexVoiceFlag = Effect.map(
  HostProcess.Environment,
  (environment) => environment.T3CODE_EXPERIMENTAL_CODEX_VOICE,
);
