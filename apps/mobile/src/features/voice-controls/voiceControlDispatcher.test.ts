import { createReadAloudController } from "@t3tools/client-runtime/read-aloud";
import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts/readAloud";
import {
  messageInThread,
  messagePlayback,
  messagePlaybackId,
  messageSegments,
} from "@t3tools/client-runtime/voice-controls/messagePlayback";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  overlayNeedsMicrophone,
  voiceButtons,
  type VoiceControlState,
  type VoiceEffect,
} from "@t3tools/client-runtime/voice-controls/voiceControls";
import { createVoiceOverlayLease } from "./io/voiceOverlayLease";
import {
  createVoiceRecording,
  type CapturedRecording,
} from "@t3tools/client-runtime/voice-controls/voiceRecording";
import {
  dispatchVoiceCommand,
  dispatchVoiceEvent,
} from "@t3tools/client-runtime/voice-controls/voiceControlDispatcher";

const ready: VoiceControlState = {
  mode: "live",
  liveBusy: false,
  recordingBusy: false,
  canRead: true,
  canLive: true,
  permitted: true,
  blocked: false,
  liveBlocked: false,
  audioInputBusy: false,
  canStartLive: true,
  liveConnected: false,
  liveStopping: false,
  muted: false,
  recording: false,
  recordingPreparing: false,
  recordingSending: false,
  canRecord: true,
  readEnabled: false,
  floating: false,
  overlayOpening: false,
};

function fakeVoiceSurface() {
  const events: string[] = [];
  const track = (effect: VoiceEffect) => () => {
    events.push(effect);
  };
  const adapters = {
    dismissKeyboard: track("dismissKeyboard"),
    stopManualPlayback: track("stopManualPlayback"),
    enableReading: track("enableReading"),
    disableReading: track("disableReading"),
    write: track("write"),
    read: track("read"),
    live: track("live"),
    startLive: track("startLive"),
    stopLive: track("stopLive"),
    toggleMute: track("toggleMute"),
    startRecording: track("startRecording"),
    finishRecording: track("finishRecording"),
    saveRecording: track("saveRecording"),
    resumeReading: track("resumeReading"),
    cancelAndResumeRecording: track("cancelAndResumeRecording"),
    previous: track("previous"),
    next: track("next"),
    pause: track("pause"),
    play: track("play"),
    stopCurrent: track("stopCurrent"),
    stopOverlay: track("stopOverlay"),
  };
  return { adapters, events };
}

function fakeRecording() {
  const events: string[] = [];
  const target = { environmentId: "environment", threadId: "conversation" };
  const access = { target, connected: true, authorized: true, focused: true, blocked: false };
  const track =
    (event: string) =>
    async (..._input: unknown[]) => {
      events.push(event);
    };
  const failed = vi.fn();
  const ports = {
    access: () => access,
    reserveFocus: () => {
      events.push("focus");
      return () => {
        events.push("release unused reservation");
      };
    },
    playbackRequested: true,
    stopCurrent: () => {
      events.push("stop");
    },
    suspend: async () => {
      events.push("suspend");
      return true;
    },
    resume: track("resume"),
    capture: async (_signal: AbortSignal): Promise<CapturedRecording | null> => {
      events.push("capture");
      return { id: "saved", interrupted: false };
    },
    transcribe: vi.fn(async (_id: string, _signal: AbortSignal) => {
      events.push("transcribe");
      return "message";
    }),
    send: vi.fn(async (_id: string, _text: string, _signal: AbortSignal) => {
      events.push("send");
      return true;
    }),
    sent: vi.fn(),
    progress: () => {},
    failed,
    finished: () => {
      events.push("finish");
    },
  };
  return { events, access, ports, controller: createVoiceRecording() };
}

describe("shared conversation voice controls", () => {
  it("toggles the current voice recording and falls back when no command is safe", () => {
    const { events, adapters } = fakeVoiceSurface();
    const read = { ...ready, mode: "read" as const };
    for (const state of [
      ready,
      { ...read, mode: "write" as const },
      { ...read, permitted: false },
      { ...read, blocked: true },
      { ...read, recordingBusy: true },
    ]) {
      expect(dispatchVoiceCommand(state, adapters)).toBe(false);
    }
    expect(dispatchVoiceCommand(read, adapters)).toBe(true);
    expect(dispatchVoiceCommand({ ...read, recording: true, recordingBusy: true }, adapters)).toBe(
      true,
    );
    expect(events).toEqual(["startRecording", "finishRecording"]);
  });

  it("dismisses the write editor before entering either voice mode", () => {
    const state = { ...ready, mode: "write" as const };
    const read = fakeVoiceSurface();
    const live = fakeVoiceSurface();
    dispatchVoiceEvent(state, { type: "select", mode: "read" }, read.adapters);
    dispatchVoiceEvent(state, { type: "select", mode: "live" }, live.adapters);
    expect(read.events).toEqual(["dismissKeyboard", "stopManualPlayback", "enableReading", "read"]);
    expect(live.events).toEqual(["dismissKeyboard", "disableReading", "live"]);
  });

  it("keeps Read from here scoped to its message and routes the transport while automatic reading is idle", async () => {
    const route = { environmentId: "server", threadId: "thread" };
    const id = messagePlaybackId(route, "message");
    const text = "משפט ראשון. משפט שני!\n\nמשפט אחרון.";
    const finished = Promise.withResolvers<void>();
    const playing = Promise.withResolvers<void>();
    const player = createReadAloudController(async () => ({
      play: () => Promise.resolve(),
      pause() {},
      stop: () => finished.resolve(),
      finished: finished.promise,
    }));
    const unsubscribe = player.subscribe(() => {
      if (player.getSnapshot().status === "playing") playing.resolve();
    });
    const run = player.start(
      id,
      text,
      { ...DEFAULT_READ_ALOUD_SETTINGS, provider: "system" },
      text.indexOf("שני"),
      true,
    );
    try {
      await playing.promise;
      const snapshot = player.getSnapshot();
      expect(messageInThread(route, snapshot)).toBe(id);
      expect(messageInThread({ ...route, threadId: "other" }, snapshot)).toBeUndefined();
      expect(messageInThread({ ...route, environmentId: "other" }, snapshot)).toBeUndefined();
      expect(messageInThread(route, { id: "preview", status: "playing" })).toBeUndefined();
      expect(
        messageInThread(route, {
          ...snapshot,
          id: messagePlaybackId({ ...route, threadId: "thread:other" }, "message"),
        }),
      ).toBeUndefined();
      const segments = messageSegments(player.getReadingSpeech(id)!);
      const position = segments.findLastIndex(
        (segment) => segment.at <= player.getSpokenOffset(id)!,
      );
      const playback = messagePlayback(snapshot, segments, position);
      expect(playback).toMatchObject({ previous: true, next: true, currentText: "משפט שני!" });
      const { events, adapters } = fakeVoiceSurface();
      const state = {
        ...ready,
        mode: "read" as const,
        readEnabled: true,
        messageReading: true,
        playback,
      };
      dispatchVoiceEvent({ ...state, mode: "write" }, { type: "select", mode: "read" }, adapters);
      for (const action of ["previous", "next", "pause", "stopPlayback"] as const)
        dispatchVoiceEvent(state, { type: "control", action }, adapters);
      player.pause();
      dispatchVoiceEvent(
        { ...state, playback: messagePlayback(player.getSnapshot(), segments, position) },
        { type: "control", action: "pause" },
        adapters,
      );
      expect(events).toEqual([
        "dismissKeyboard",
        "read",
        "previous",
        "next",
        "pause",
        "stopCurrent",
        "play",
      ]);
      const background = fakeVoiceSurface();
      dispatchVoiceEvent(state, { type: "background" }, background.adapters);
      expect(background.events).not.toContain("stopCurrent");
      dispatchVoiceEvent(state, { type: "end" }, background.adapters);
      expect(background.events).toContain("stopCurrent");
    } finally {
      unsubscribe();
      player.stop();
      await run;
    }
  });

  it("uses the same command for the chat and overlay, and cancels a floating connection", () => {
    const { events, adapters } = fakeVoiceSurface();
    dispatchVoiceEvent(ready, { type: "control", action: "liveStart" }, adapters);
    const connecting = { ...ready, floating: true, liveBusy: true };
    dispatchVoiceEvent(connecting, { type: "background" }, adapters);
    dispatchVoiceEvent(connecting, { type: "control", action: "liveEnd" }, adapters);
    dispatchVoiceEvent({ ...ready, mode: "write" }, { type: "control", action: "mute" }, adapters);
    expect(events).toEqual([
      "stopManualPlayback",
      "startLive",
      "saveRecording",
      "disableReading",
      "stopLive",
      "stopOverlay",
      "write",
    ]);
  });

  it("keeps a floating Live session while muting and enforces audio ownership and eligibility", () => {
    const { events, adapters } = fakeVoiceSurface();
    const connected = { ...ready, liveBusy: true, liveConnected: true, floating: true };
    dispatchVoiceEvent(connected, { type: "control", action: "mute" }, adapters);
    dispatchVoiceEvent(connected, { type: "select", mode: "read" }, adapters);
    dispatchVoiceEvent(
      { ...ready, permitted: false },
      { type: "control", action: "liveStart" },
      adapters,
    );
    expect(events).toEqual(["toggleMute"]);
    expect(voiceButtons({ ...connected, muted: true })[0]?.intent).toBe("unmute");
    expect(voiceButtons({ ...ready, mode: "read", recording: true }).at(-1)?.intent).toBe(
      "sendRecording",
    );
  });

  it("resumes reading before each one-shot submission across two recordings", async () => {
    const { events, ports, controller } = fakeRecording();
    await controller.start(ports);
    await controller.start(ports);
    const once = [
      "focus",
      "stop",
      "suspend",
      "capture",
      "release unused reservation",
      "transcribe",
      "resume",
      "send",
      "resume",
      "finish",
    ];
    expect(events).toEqual([...once, ...once]);
    expect(ports.sent).toHaveBeenCalledTimes(2);
  });

  it("releases the focus reservation even if the microphone never opens", async () => {
    const { events, ports, controller } = fakeRecording();
    await controller.start({ ...ports, playbackRequested: false, suspend: async () => false });
    expect(events).toEqual(["focus", "release unused reservation", "resume", "finish"]);
  });

  it("leaves an interrupted recording for the user and sends it only when asked", async () => {
    const { ports, controller } = fakeRecording();
    await controller.start({ ...ports, capture: async () => ({ id: "saved", interrupted: true }) });
    expect(ports.transcribe).not.toHaveBeenCalled();
    expect(ports.send).not.toHaveBeenCalled();
    await controller.deliver(ports, "saved");
    expect(ports.send).toHaveBeenCalledOnce();
    expect(ports.sent).toHaveBeenCalledExactlyOnceWith("saved");
  });

  it.each([
    ["thread", "access"],
    ["permission", "access"],
    ["blocked", "blocked"],
    ["connection", "offline"],
  ] as const)(
    "holds the recording when %s changes after resuming playback",
    async (change, why) => {
      const { access, ports, controller } = fakeRecording();
      await controller.start({
        ...ports,
        resume: async () => {
          if (change === "thread") access.target = { ...access.target, threadId: "another" };
          if (change === "permission") access.authorized = false;
          if (change === "blocked") access.blocked = true;
          if (change === "connection") access.connected = false;
        },
      });
      expect(ports.send).not.toHaveBeenCalled();
      expect(ports.sent).not.toHaveBeenCalled();
      expect(ports.failed).toHaveBeenCalledExactlyOnceWith({ kind: "held", reason: why });
    },
  );

  it("keeps a recording that could not be transcribed or sent", async () => {
    const { ports, controller } = fakeRecording();
    const error = new Error("offline");
    ports.transcribe.mockRejectedValueOnce(error);
    await controller.start(ports);
    expect(ports.failed).toHaveBeenLastCalledWith({ kind: "transcription", error });
    ports.send.mockResolvedValueOnce(false);
    await controller.deliver(ports, "saved");
    expect(ports.failed).toHaveBeenLastCalledWith({ kind: "send" });
    expect(ports.sent).not.toHaveBeenCalled();
    await controller.deliver(ports, "saved");
    expect(ports.sent).toHaveBeenCalledExactlyOnceWith("saved");
  });

  it.each(["capture", "resume"] as const)(
    "cancels during %s without sending or reopening audio",
    async (step) => {
      const { ports, controller, events } = fakeRecording();
      const entered = Promise.withResolvers<void>();
      const pending = Promise.withResolvers<void>();
      const wait = async () => {
        entered.resolve();
        await pending.promise;
      };
      const run = controller.start({
        ...ports,
        capture: async (signal) => {
          if (step === "capture") await wait();
          return ports.capture(signal);
        },
        resume: step === "resume" ? wait : ports.resume,
      });
      await entered.promise;
      controller.cancel();
      pending.resolve();
      await run;
      expect(events).toEqual([
        "focus",
        "stop",
        "suspend",
        "capture",
        "release unused reservation",
        ...(step === "resume" ? ["transcribe"] : []),
        "finish",
      ]);
      expect(ports.send).not.toHaveBeenCalled();
      expect(controller.phase()).toBe("idle");
    },
  );

  it("ignores a transcript arriving after cancellation and holds a single capture until cleanup", async () => {
    const { ports, controller } = fakeRecording();
    const transcript = Promise.withResolvers<string>();
    const transcribing = Promise.withResolvers<void>();
    ports.transcribe.mockImplementationOnce(() => {
      transcribing.resolve();
      return transcript.promise;
    });
    const pending = controller.start(ports);
    await transcribing.promise;
    controller.cancel();
    await controller.start(ports);
    transcript.resolve("late transcript");
    await pending;
    expect(ports.send).not.toHaveBeenCalled();
    expect(controller.phase()).toBe("idle");
  });

  it("keeps read mode through a locked screen and a lost connection", () => {
    const read = { ...ready, mode: "read" as const, readEnabled: true, recording: true };
    const { events, adapters } = fakeVoiceSurface();
    dispatchVoiceEvent(read, { type: "background" }, adapters);
    dispatchVoiceEvent(read, { type: "offline" }, adapters);
    expect(events).toEqual([]);
    dispatchVoiceEvent(read, { type: "leave" }, adapters);
    expect(events).toEqual(["saveRecording", "disableReading", "stopLive", "stopOverlay"]);
    dispatchVoiceEvent({ ...read, readEnabled: false }, { type: "resume" }, adapters);
    expect(events.at(-1)).toBe("enableReading");
  });
});

describe("floating voice lease", () => {
  const snapshot = {
    title: "Conversation",
    kind: "liveListening",
    tone: "listen",
    icon: "mic",
    workingDots: false,
    status: "Listening",
    callLayout: true,
    slots: [],
    compactRed: { slot: "red", action: "liveEnd", icon: "hangup", label: "End", enabled: true },
    panelTitle: "Voice",
    collapseLabel: "Collapse",
    openLabel: "Open",
    endLabel: "End",
  } as const;

  it("does not grant a late overlay start after ending the conversation", async () => {
    const nativeStarted = Promise.withResolvers<boolean>();
    const received = Promise.withResolvers<void>();
    const stop = vi.fn(async () => {});
    const lease = createVoiceOverlayLease({
      prepare: async () => "ready",
      start: () => {
        received.resolve();
        return nativeStarted.promise;
      },
      stop,
    });
    const ready = vi.fn();
    const open = lease.open({ snapshot, valid: () => true, ready, changed: () => {} });
    await received.promise;
    lease.stop();
    nativeStarted.resolve(true);
    await open;
    expect(stop).toHaveBeenCalledOnce();
    expect(ready).not.toHaveBeenCalled();
    expect(lease.active()).toBe(false);
  });

  it("releases a native start completing after the route loses permission", async () => {
    let allowed = true;
    const stop = vi.fn(async () => {});
    const lease = createVoiceOverlayLease({
      prepare: async () => "ready",
      start: async () => {
        allowed = false;
        return true;
      },
      stop,
    });
    const ready = vi.fn();
    await lease.open({ snapshot, valid: () => allowed, ready, changed: () => {} });
    expect(stop).toHaveBeenCalledOnce();
    expect(ready).not.toHaveBeenCalled();
    expect(lease.active()).toBe(false);
  });

  it("keeps reading through the permissions flow and retries without a microphone", async () => {
    const permission = Promise.withResolvers<"notifications-permission">();
    const prepare = vi
      .fn()
      .mockImplementationOnce(() => permission.promise)
      .mockResolvedValueOnce("ready");
    const start = vi.fn(async () => true);
    const changed = vi.fn();
    const lease = createVoiceOverlayLease({ prepare, start, stop: async () => {} });
    const read = { ...ready, mode: "read" as const, readEnabled: true };
    const options = {
      snapshot: { ...snapshot, microphoneService: overlayNeedsMicrophone(read.mode, false) },
      valid: () => true,
      ready: vi.fn(),
      changed,
    };
    const opening = lease.open(options);
    const { events, adapters } = fakeVoiceSurface();
    dispatchVoiceEvent(
      { ...read, overlayOpening: lease.opening() },
      { type: "background" },
      adapters,
    );
    expect(events).toEqual([]);
    permission.resolve("notifications-permission");
    await opening;
    expect(changed.mock.calls).toEqual([["opening"], ["notifications-permission"]]);
    expect(start).not.toHaveBeenCalled();
    expect(lease.opening()).toBe(false);

    await lease.open(options);
    expect(prepare.mock.calls.map(([needsMicrophone]) => needsMicrophone)).toEqual([false, false]);
    expect(start).toHaveBeenCalledExactlyOnceWith(options.snapshot);
    expect(options.ready).toHaveBeenCalledOnce();
    expect(overlayNeedsMicrophone("live", false)).toBe(true);
    expect(overlayNeedsMicrophone("read", true)).toBe(true);
  });

  it("cancels the settings return and cannot start audio on a superseded route", async () => {
    const permission = Promise.withResolvers<"ready">();
    const prepare = vi.fn((_needsMicrophone: boolean, _signal: AbortSignal) => permission.promise);
    const start = vi.fn(async () => true);
    const ready = vi.fn();
    const lease = createVoiceOverlayLease({ prepare, start, stop: async () => {} });
    const opening = lease.open({ snapshot, valid: () => true, ready, changed: () => {} });
    lease.stop();
    expect(prepare.mock.calls[0]?.[1].aborted).toBe(true);
    permission.resolve("ready");
    await opening;
    expect(start).not.toHaveBeenCalled();
    expect(ready).not.toHaveBeenCalled();
    expect(lease.opening()).toBe(false);
  });
});
