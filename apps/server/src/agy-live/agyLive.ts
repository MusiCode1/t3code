import { VoiceOperationError } from "@t3tools/contracts";
import type {
  ProviderAdapterRealtimeVoiceCall,
  ProviderAdapterRuntimePolicy,
} from "@t3tools/provider-core/server/ProviderAdapter";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import type { AntigravityAuth } from "../provider/AntigravityAuth.ts";
import {
  agyOnboardingComplete,
  agyTerminalArgs,
  agyTerminalEnvironment,
  agyTerminalMode,
} from "./core/launch.ts";
import { openAudioEndpoint } from "./io/audioEndpoint.ts";
import { prepareLiveHome } from "./io/liveHome.ts";
import { startLiveTerminal } from "./io/liveTerminal.ts";

const isVoiceOperationError = Schema.is(VoiceOperationError);

const START_TIMEOUT = "20 seconds";

export interface AgyLiveInput {
  readonly sessionId: string;
  readonly cwd: string;
  readonly runtimePolicy: ProviderAdapterRuntimePolicy;
  readonly processEnvironment?: NodeJS.ProcessEnv | undefined;
  readonly offer?: string | undefined;
}

/** Runs an Antigravity Live call in a hidden agy terminal that owns the conversation. */
export const makeAgyLive = <E>(options: {
  readonly profileDirectory: string;
  readonly userHome: string;
  /** The executable and environment that `agy acp` runs with. */
  readonly prepareSpawn: (
    cwd: string,
    environment: NodeJS.ProcessEnv | undefined,
  ) => Effect.Effect<
    { readonly command: string; readonly env?: NodeJS.ProcessEnv | undefined },
    E,
    Scope.Scope
  >;
  readonly withProcess: AntigravityAuth["withProcess"];
}) =>
  Effect.fn("agyLive.start")(function* (input: AgyLiveInput) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    if (input.offer !== undefined) return yield* new VoiceOperationError({ reason: "signaling" });
    const mode = agyTerminalMode(input.runtimePolicy);
    if (mode === undefined) return yield* new VoiceOperationError({ reason: "runtime-policy" });
    if ((yield* HostProcess.Platform) === "win32") {
      return yield* new VoiceOperationError({ reason: "unavailable" });
    }

    const scope = yield* Scope.fork(yield* Effect.scope);
    return yield* Effect.gen(function* () {
      const { command, env } = yield* options.prepareSpawn(input.cwd, input.processEnvironment);
      const onboarding = yield* fs
        .readFileString(
          path.join(options.profileDirectory, "antigravity-acp", "cache", "onboarding.json"),
        )
        .pipe(Effect.orElseSucceed(() => ""));
      const home = yield* prepareLiveHome(options);
      if (!agyOnboardingComplete(onboarding)) {
        yield* Effect.logWarning(
          "Antigravity Live needs the terms and data-use screen answered once. Run agy with this HOME.",
          { home },
        );
        return yield* new VoiceOperationError({ reason: "unavailable" });
      }
      const endpoint = yield* openAudioEndpoint();
      const terminal = yield* startLiveTerminal({
        command,
        args: agyTerminalArgs({ sessionId: input.sessionId, mode, cwd: input.cwd }),
        cwd: input.cwd,
        env: agyTerminalEnvironment({ base: env ?? {}, home, audioAddress: endpoint.address }),
      });
      yield* endpoint.connected.pipe(
        Effect.raceFirst(
          terminal.exited.pipe(
            Effect.flatMap(() => Effect.fail(new VoiceOperationError({ reason: "signaling" }))),
          ),
        ),
        Effect.timeoutOrElse({
          duration: START_TIMEOUT,
          orElse: () => Effect.fail(new VoiceOperationError({ reason: "signaling" })),
        }),
      );
      return {
        audio: endpoint.audio,
        awaitTerminal: Effect.raceFirst(
          endpoint.disconnected.pipe(Effect.as("closed" as const)),
          terminal.exited.pipe(
            Effect.map(({ exitCode }) => (exitCode === 0 ? ("closed" as const) : "error")),
          ),
        ),
      } satisfies ProviderAdapterRealtimeVoiceCall;
    }).pipe(
      // Signing out stops the call like any other agy process.
      (start) => options.withProcess(Scope.close(scope, Exit.void), start),
      Scope.provide(scope),
      Effect.mapError((error) =>
        isVoiceOperationError(error) ? error : VoiceOperationError.withCause("signaling", error),
      ),
      Effect.tapError((error) =>
        Effect.logWarning("Antigravity Live did not start.", { reason: error.reason, error }),
      ),
    );
  });
