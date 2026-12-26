import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import {
  newVoiceCommand,
  readTerminal,
  retryVoiceCommand,
  type VoiceCommandStep,
} from "../core/voiceCommand.ts";

const RETRY_DELAY = "700 millis";
const EXIT_TIMEOUT = "6 seconds";

/** A hidden agy terminal that opens voice by itself. It ends with the scope. */
export const startLiveTerminal = Effect.fn("antigravityLive.startLiveTerminal")(function* (input: {
  readonly command: string;
  readonly args: string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
}) {
  const pty = yield* PtyAdapter.PtyAdapter;
  const exited = yield* Deferred.make<PtyAdapter.PtyExitEvent>();
  const terminal = yield* Effect.acquireRelease(
    pty
      .spawn({
        shell: input.command,
        args: input.args,
        cwd: input.cwd,
        env: input.env,
        cols: 120,
        rows: 40,
      })
      .pipe(
        Effect.tap((process) =>
          Effect.sync(() =>
            process.onExit((event) => Deferred.doneUnsafe(exited, Effect.succeed(event))),
          ),
        ),
      ),
    (process) =>
      Effect.gen(function* () {
        if (yield* Deferred.isDone(exited)) return;
        yield* Effect.sync(() => process.kill("SIGTERM"));
        yield* Deferred.await(exited).pipe(
          Effect.timeoutOrElse({
            duration: EXIT_TIMEOUT,
            orElse: () =>
              Effect.sync(() => process.kill("SIGKILL")).pipe(
                Effect.andThen(Deferred.await(exited)),
                Effect.timeoutOption(EXIT_TIMEOUT),
              ),
          }),
        );
      }),
  );

  const output = yield* Queue.unbounded<string>();
  yield* Effect.acquireRelease(
    Effect.sync(() => terminal.onData((data) => Queue.offerUnsafe(output, data))),
    (stop) => Effect.sync(stop),
  );
  let command = newVoiceCommand;
  const apply = (step: VoiceCommandStep) => {
    command = step.command;
    if (step.write !== undefined) terminal.write(step.write);
  };
  yield* Queue.take(output).pipe(
    Effect.tap((data) => Effect.sync(() => apply(readTerminal(command, data)))),
    Effect.flatMap(() =>
      command.phase === "waiting"
        ? Effect.sleep(RETRY_DELAY).pipe(
            Effect.andThen(Effect.sync(() => apply(retryVoiceCommand(command)))),
          )
        : Effect.void,
    ),
    Effect.forever,
    Effect.forkScoped,
  );
  return { exited: Deferred.await(exited) };
});
