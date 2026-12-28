import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  VOICE_AUDIO_MAX_FRAME_BYTES,
  VOICE_AUDIO_PATH,
  VoiceCallInput,
} from "@t3tools/contracts/voice";
import type { VoiceAudioEvent } from "@t3tools/contracts/voice";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Socket from "effect/socket/Socket";
import { authenticateMediaRequest } from "../../auth/http.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import * as RealtimeVoice from "../../orchestration-v2/RealtimeVoice.ts";
import { requestUrl } from "../../requestUrl.ts";

// Clients stream silence too, so a quiet socket belongs to a client that is gone.
const IDLE_TIMEOUT = "15 seconds";
/** Speech waiting for a stalled client; older speech is dropped. */
const MAX_QUEUED_FRAMES = 500;

const decodeCall = Schema.decodeUnknownEffect(VoiceCallInput);
const encodeEvent = (event: VoiceAudioEvent) => JSON.stringify(event);

type CallAudio = Effect.Success<ReturnType<RealtimeVoice.RealtimeVoice["Service"]["openAudio"]>>;

export const runVoiceAudioSocket = Effect.fn("voiceControls.runVoiceAudioSocket")(function* (
  socket: Socket.Socket,
  audio: CallAudio,
) {
  const writer = yield* socket.writer;
  const reader = yield* socket.reader;
  const outgoing = yield* Queue.sliding<Uint8Array | string>(MAX_QUEUED_FRAMES);
  yield* writer.write(encodeEvent({ type: "ready" }));
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      audio.listen((event) => {
        if (event !== "clear") return void Queue.offerUnsafe(outgoing, event);
        while (Queue.takeUnsafe(outgoing) !== undefined);
        Queue.offerUnsafe(outgoing, encodeEvent({ type: "clear" }));
      }),
    ),
    (stop) => Effect.sync(stop),
  );
  const send = Queue.take(outgoing).pipe(
    Effect.flatMap((data) => writer.write(data)),
    Effect.forever,
  );
  const receive = Effect.gen(function* () {
    while (true) {
      const frames = yield* reader.pull.pipe(Effect.timeoutOption(IDLE_TIMEOUT));
      if (Option.isNone(frames)) return;
      for (const frame of frames.value) {
        if (
          typeof frame === "string" ||
          frame.byteLength > VOICE_AUDIO_MAX_FRAME_BYTES ||
          frame.byteLength % 2 !== 0
        ) {
          return yield* writer.write(new Socket.CloseEvent(1008, "Invalid audio frame"));
        }
        audio.capture(frame);
      }
    }
  });
  const ended = audio.ended.pipe(
    Effect.andThen(writer.write(new Socket.CloseEvent(1000, "Voice call ended"))),
  );
  yield* Effect.raceAllFirst([send, receive, ended]).pipe(Effect.ignore);
}, Effect.scoped);

export const voiceAudioRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const sessions = yield* SessionStore.SessionStore;
    const voice = Option.getOrElse(
      yield* Effect.serviceOption(RealtimeVoice.RealtimeVoice),
      () => RealtimeVoice.unavailable,
    );
    return HttpRouter.add(
      "GET",
      VOICE_AUDIO_PATH,
      Effect.gen(function* () {
        const session = yield* authenticateMediaRequest(AuthOrchestrationOperateScope);
        const request = yield* HttpServerRequest.HttpServerRequest;
        const query = Option.map(requestUrl(request), (url) =>
          Object.fromEntries(url.searchParams),
        );
        const call = yield* decodeCall(Option.getOrUndefined(query)).pipe(Effect.option);
        if (Option.isNone(call)) return HttpServerResponse.empty({ status: 400 });
        const audio = yield* voice.openAudio(call.value).pipe(Effect.option);
        if (Option.isNone(audio)) return HttpServerResponse.empty({ status: 404 });
        // Voice drives the agent, so the socket closes with its session like the RPC socket.
        yield* Effect.raceFirst(
          runVoiceAudioSocket(yield* request.upgrade, audio.value),
          sessions
            .awaitInvalidation(session.sessionId, session.proofKeyThumbprint)
            .pipe(Effect.ignore),
        );
        return HttpServerResponse.empty();
      }).pipe(Effect.scoped),
    );
  }),
);
