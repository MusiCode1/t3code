import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useLocale } from "gt-react-native";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { AppState } from "react-native";

import { connectionAtomRuntime } from "../../connection/runtime";
import {
  acquireAudioSession,
  isAudioSessionOwner,
  releaseAudioSession,
} from "../../lib/audioSession";
import { keepScreenAwakeWhileForeground } from "../../lib/keepScreenAwake";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { retryVoiceStop } from "../threads/codexRealtimeVoiceStop";
import type {
  VoiceCallEnd,
  VoiceCallFailure,
} from "@t3tools/client-runtime/voice-controls/voiceCall";

const startVoice = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "voice:start",
  tag: WS_METHODS.voiceStart,
});
const stopVoice = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "voice:stop",
  tag: WS_METHODS.voiceStop,
});
const voiceEvents = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "voice:events",
  tag: WS_METHODS.voiceSubscribe,
  completeWhen: (event) => event.status !== "started",
  idleTtlMs: 0,
});

export interface VoiceCall {
  readonly callId: string;
  readonly controller: AbortController;
  readonly releaseScreenWakeLock: () => void;
  audio?: ReturnType<typeof acquireAudioSession>;
  startRequested?: true;
  deadline?: ReturnType<typeof setTimeout>;
  closed: boolean;
}

export function createVoiceCall(): VoiceCall {
  return {
    callId: uuidv4(),
    controller: new AbortController(),
    releaseScreenWakeLock: keepScreenAwakeWhileForeground(),
    closed: false,
  };
}

export function useVoiceCallSession<Call extends VoiceCall>(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  allowBackground: (() => boolean) | undefined,
  closeTransport: (call: Call) => void,
  onEnd: (event: VoiceCallEnd) => void,
) {
  const current = useRef<Call | null>(null);
  const getCall = useCallback(() => current.current, []);
  const backgroundAllowed = useEffectEvent(() => allowBackground?.() === true);
  const language = useLocale();
  const canStart = useAtomValue(startVoice.permissionAtom(environmentId));
  const options = { reportFailure: false, reportDefect: false };
  const sendStart = useAtomCommand(startVoice, options);
  const sendStop = useCallback(
    (callId: string) =>
      retryVoiceStop(async (signal) => {
        const result = await runAtomCommand(
          appAtomRegistry,
          stopVoice,
          { environmentId, input: { threadId, callId } },
          { reportFailure: false, reportDefect: false, signal },
        );
        return result._tag === "Success";
      }),
    [environmentId, threadId],
  );
  const [callId, setCallId] = useState<string | null>(null);
  const event = useEnvironmentQuery(
    callId === null
      ? null
      : voiceEvents({
          environmentId,
          input: { threadId, callId },
        }),
  );

  const closeLocal = useCallback(
    (call: Call) => {
      if (call.closed) return;
      call.closed = true;
      call.releaseScreenWakeLock();
      clearTimeout(call.deadline);
      call.controller.abort();
      closeTransport(call);
      if (call.audio) void releaseAudioSession(call.audio).catch(() => undefined);
    },
    [closeTransport],
  );

  const stop = useCallback(
    async (reason?: VoiceCallFailure) => {
      const call = current.current;
      if (call === null || call.closed) return;
      onEnd({ type: "stopping" });
      setCallId(null);
      closeLocal(call);
      if (call.startRequested && !(await sendStop(call.callId))) {
        reason = reason ?? "provider";
      }
      if (current.current === call) {
        current.current = null;
        onEnd({ type: "stopped", failure: reason });
      }
    },
    [closeLocal, onEnd, sendStop],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- responds to app lifecycle and releases native audio
  useEffect(() => {
    const stopOnBackground = AppState.addEventListener("change", (next) => {
      if (next === "background" && !backgroundAllowed()) void stop();
    });
    return () => {
      stopOnBackground.remove();
      const call = current.current;
      current.current = null;
      if (call === null || call.closed) return;
      closeLocal(call);
      if (call.startRequested) void sendStop(call.callId);
    };
  }, [closeLocal, sendStop, stop]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remote terminal event releases native audio
  useEffect(() => {
    if (event.data?.status === "closed") void stop();
    if (event.data?.status === "error" || event.error !== null) void stop("provider");
  }, [event.data, event.error, stop]);

  const begin = (create: () => Call) => {
    if (!canStart || current.current !== null) return;
    const call = create();
    current.current = call;
    return call;
  };

  const acquireMicrophone = (call: Call) => {
    call.audio = acquireAudioSession("recording", () => {
      if (!call.closed) void stop();
    });
    return isAudioSessionOwner(call.audio);
  };

  const startOnServer = async (call: Call, timeoutMs: number, offer?: string) => {
    call.startRequested = true;
    clearTimeout(call.deadline);
    call.deadline = setTimeout(() => void stop("signaling"), timeoutMs);
    const result = await sendStart(
      {
        environmentId,
        input: {
          threadId,
          callId: call.callId,
          ...(offer === undefined ? {} : { offer }),
          language,
        },
      },
      { signal: call.controller.signal },
    );
    if (call.closed) return;
    clearTimeout(call.deadline);
    if (result._tag === "Failure") {
      const error = result.cause.reasons.find((reason) => reason._tag === "Fail")?.error;
      await stop(error?._tag === "VoiceOperationError" ? error.reason : "signaling");
      return;
    }
    setCallId(call.callId);
    return result.value;
  };

  return { canStart, begin, getCall, acquireMicrophone, startOnServer, stop };
}
