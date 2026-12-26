import * as NodeNet from "node:net";
import type { ProviderAdapterVoiceAudio } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { newSpeaker, readSpeaker, SPEAKER_ACCEPT } from "../core/audioProtocol.ts";
import { emptyMicrophone, nextMicrophoneFrame, pushMicrophone } from "../core/microphoneBuffer.ts";

// agy's microphone connection sends nothing; its speaker connection introduces itself at once.
const MICROPHONE_SILENCE_MS = 400;
const MAX_UNSENT_MICROPHONE_BYTES = 64_000;

class AudioEndpointError extends Schema.TaggedError<AudioEndpointError>()("AudioEndpointError", {
  cause: Schema.Defect(),
}) {}

/** The loopback address agy uses as its microphone and speaker, for one call. */
export const openAudioEndpoint = Effect.fn("antigravityLive.openAudioEndpoint")(function* () {
  const connected = yield* Deferred.make<void>();
  const disconnected = yield* Deferred.make<void>();
  let buffer = emptyMicrophone;
  const sockets = new Set<NodeNet.Socket>();
  let microphone: NodeNet.Socket | undefined;
  let speaker: NodeNet.Socket | undefined;
  let listener: ((event: Uint8Array | "clear") => void) | undefined;

  const reportConnected = () => {
    if (microphone && speaker) Deferred.doneUnsafe(connected, Effect.void);
  };

  const accept = (socket: NodeNet.Socket) => {
    sockets.add(socket);
    socket.setNoDelay(true);
    socket.on("error", () => socket.destroy());
    let reading = newSpeaker;
    socket.setTimeout(MICROPHONE_SILENCE_MS, () => {
      socket.setTimeout(0);
      if (microphone) return void socket.destroy();
      microphone = socket;
      reportConnected();
    });
    socket.on("data", (chunk) => {
      socket.setTimeout(0);
      if (socket === microphone) return;
      if (speaker !== undefined && speaker !== socket) return void socket.destroy();
      const { state, events } = readSpeaker(reading, chunk);
      reading = state;
      if (state.phase === "invalid") return void socket.destroy();
      for (const event of events) {
        if (event === "accepted") {
          speaker = socket;
          socket.write(SPEAKER_ACCEPT);
          reportConnected();
        } else listener?.(event);
      }
    });
    socket.on("close", () => {
      sockets.delete(socket);
      if (socket !== microphone && socket !== speaker) return;
      if (socket === microphone) microphone = undefined;
      else speaker = undefined;
      Deferred.doneUnsafe(disconnected, Effect.void);
    });
  };

  const port = yield* Effect.acquireRelease(
    Effect.callback<{ server: NodeNet.Server; port: number }, AudioEndpointError>((resume) => {
      const server = NodeNet.createServer(accept);
      server.once("error", (cause) => resume(Effect.fail(new AudioEndpointError({ cause }))));
      server.listen({ host: "127.0.0.1", port: 0 }, () => {
        const address = server.address();
        resume(
          typeof address === "object" && address !== null
            ? Effect.succeed({ server, port: address.port })
            : Effect.fail(new AudioEndpointError({ cause: "The endpoint has no port." })),
        );
      });
    }),
    ({ server }) =>
      Effect.sync(() => {
        server.close();
        for (const socket of sockets) socket.destroy();
      }),
  );

  yield* Effect.gen(function* () {
    const clock = yield* Clock.Clock;
    for (;;) {
      const nowMs = Number(clock.monotonicTimeNanosUnsafe() / 1_000_000n);
      const next = nextMicrophoneFrame(buffer, nowMs);
      buffer = next.buffer;
      if (next.frame && microphone && microphone.writableLength < MAX_UNSENT_MICROPHONE_BYTES) {
        microphone.write(next.frame);
      }
      yield* Effect.sleep(next.waitMs);
    }
  }).pipe(Effect.forkScoped);

  const audio: ProviderAdapterVoiceAudio = {
    capture: (pcm) => {
      buffer = pushMicrophone(buffer, pcm);
    },
    listen: (next) => {
      listener = next;
      return () => {
        if (listener === next) listener = undefined;
      };
    },
  };
  return {
    address: `127.0.0.1:${port.port}`,
    audio,
    connected: Deferred.await(connected),
    disconnected: Deferred.await(disconnected),
  };
});
