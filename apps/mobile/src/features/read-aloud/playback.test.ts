import {
  BearerConnectionTarget,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Option from "effect/Option";
import { appAtomRegistry as registry } from "../../state/atom-registry";
import { playbackSettings } from "./voiceCatalogSelection";
import { voiceCatalogCredentialRevision } from "./voiceCatalogTransport";

import { startSpeechSynthesis } from "@t3tools/client-runtime/voice-input";
import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts/readAloud";
import { beforeEach, afterEach, describe, expect, it, vi } from "vite-plus/test";
import * as Speech from "expo-speech";
import { AppState, Platform } from "react-native";
import {
  createAudioPlayer,
  createAudioPlaylist,
  setAudioModeAsync,
  type AudioStatus,
} from "expo-audio";
import { File } from "expo-file-system";
import { acquireAudioSession, releaseAudioSession } from "../../lib/audioSession";
import { readAloudController } from "./playback";

vi.mock("react-native", () => ({
  AppState: {
    get currentState() {
      return "active";
    },
    addEventListener: () => ({ remove() {} }),
  },
  Platform: {
    get OS() {
      return "ios";
    },
  },
}));
const native = vi.hoisted(() => ({
  listen:
    vi.fn<
      (event: string, listener: (event: { kind: "navigation"; direction: 1 }) => void) => void
    >(),
  send: vi.fn<() => Response>(),
  authorize: vi.fn<() => Promise<void>>(),
  checked: vi.fn(),
  detach: vi.fn<() => Promise<void>>(),
  remove: vi.fn(),
  begin: vi.fn<() => Promise<boolean>>(),
  end: vi.fn(),
  controls: false,
  unsubscribe: vi.fn(),
}));
vi.mock("expo", () => ({
  requireOptionalNativeModule: (name: string) =>
    native.controls && name === "T3MediaButtons"
      ? {
          beginSpeech: native.begin,
          endSpeech: native.end,
          speechState() {},
          addListener: () => ({ remove: native.unsubscribe }),
        }
      : null,
}));

vi.mock("expo-speech", () => ({
  getAvailableVoicesAsync: vi.fn(async () => []),
  speak: vi.fn(),
  resume: vi.fn(async () => {}),
  pause: vi.fn(async () => {}),
  stop: vi.fn(async () => {}),
}));
vi.mock("expo-audio", () => ({
  AudioModule: { setAudioSessionOwner: vi.fn() },
  setAudioModeAsync: vi.fn(async () => {}),
  setIsAudioActiveAsync: vi.fn(async () => {}),
  createAudioPlayer: vi.fn(),
  createAudioPlaylist: vi.fn(),
}));
vi.mock("expo-file-system", () => ({
  Paths: { cache: "file:///cache" },
  File: class {
    static downloadFileAsync = vi.fn(async (_url: string, destination: unknown) => destination);
    readonly uri: string;
    readonly exists = true;
    readonly delete = vi.fn();

    constructor(directory: string, name: string) {
      this.uri = `${directory}/${name}`;
    }
  },
}));
vi.mock("expo-crypto", () => ({
  randomUUID: () => (native.controls ? "12345678-1234-4234-8234-123456789abc" : "uuid"),
}));
vi.mock("../voice-input/voiceGrantStorage", () => ({ readVoiceGrant: async () => null }));
vi.mock("../../state/presentation", () => ({}));
vi.mock("../../connection/runtime", async () => ({
  connectionAtomRuntime: Atom.runtime((await import("effect/http")).FetchHttpClient.layer),
}));
vi.mock("../../lib/gateway", () => ({
  downloadEnvironmentFile: (url: string, file: File, signal: AbortSignal) =>
    File.downloadFileAsync(url, file, { signal }),
  gatewayFetch: async (_url: unknown, _options: unknown, beforeSend: () => void) => {
    await native.authorize();
    try {
      beforeSend();
    } finally {
      native.checked();
    }
    return native.send();
  },
}));
vi.mock("./readAloudStreamFile", () => ({
  readAloudStreamFileFactory: () => async () => ({
    uri: "file:///audio",
    append: async () => {},
    finish: async () => {},
    remove: native.remove,
  }),
}));
const host = EnvironmentId.make("host");
const project = ProjectId.make("demo");
const prepared: PreparedConnection = {
  environmentId: host,
  label: "Host",
  socketUrl: "wss://host.test",
  target: new BearerConnectionTarget({
    environmentId: host,
    label: "Host",
    connectionId: "fixture",
  }),
  httpBaseUrl: "https://host.test",
  httpAuthorization: { _tag: "Bearer", token: "fixture" },
};
const connection = Atom.make(Option.some(prepared)).pipe(Atom.keepAlive);
const permission = Atom.make(true).pipe(Atom.keepAlive);
const choice = { provider: "elevenlabs", credential: "tts", voice: "reader", model: "" } as const;
const selected = { projectVoiceSelections: { [host]: { [project]: choice } } };
const preferences = Atom.make(AsyncResult.success<Partial<typeof selected>>(selected)).pipe(
  Atom.keepAlive,
);
vi.mock("../../state/preferences", () => ({
  get mobilePreferencesAtom() {
    return preferences;
  },
}));
vi.mock("../../state/session", () => ({
  environmentSession: {
    preparedConnectionValueAtom: () => connection,
    sessionStateAtom: () => permission,
  },
  readEnvironmentScope: () => registry.get(permission),
}));
vi.mock("@t3tools/client-runtime/voice-input", () => ({
  startSpeechSynthesis: vi.fn(() => ({ kind: "audio" })),
  stopSpeechSynthesis: vi.fn(() => ({ kind: "stop" })),
  getSpeechSynthesisTimings: vi.fn(() => ({ kind: "timings" })),
  getSpeechSynthesisModels: vi.fn((_prepared: unknown, provider: string) => ({
    kind: "catalog",
    provider,
  })),
}));
vi.mock("../voice-input/voiceDestination", async () => {
  const { EMPTY_SPEECH_SYNTHESIS_CATALOG } = await import("@t3tools/contracts/readAloud");
  const Effect = await import("effect/Effect");
  return {
    ...original,
    startSpeechSynthesis: vi.fn(() =>
      Effect.succeed({
        url: "https://host.test/api/voice/synthesis/audio?token=stream",
        token: "stream",
      }),
    ),
    getSpeechSynthesisTimings: vi.fn(() => Effect.succeed({ words: [], done: true })),
    getSpeechSynthesisModels: vi.fn((_prepared: unknown, provider: string) =>
      Effect.succeed({
        ...EMPTY_SPEECH_SYNTHESIS_CATALOG,
        defaultModel: "server-model",
        speedAppliedByProvider: provider !== "openrouter",
      }),
    ),
  };
});

it("falls back from a removed system voice and completes playback", async () => {
  vi.mocked(Speech.getAvailableVoicesAsync).mockResolvedValue([]);
  vi.mocked(Speech.speak).mockImplementation((_text, options) => options?.onDone?.());
  try {
    await readAloudController.start("system", "reply", {
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider: "system",
      voice: "removed-voice",
    });
    expect(Speech.speak).toHaveBeenLastCalledWith(
      "reply.",
      expect.not.objectContaining({ voice: "removed-voice" }),
    );
    expect(readAloudController.getSnapshot().status).toBe("idle");
  } finally {
    readAloudController.stop();
  }
});

it.each([
  ["ios", 1 + 0.5 / 3],
  ["android", 1.5],
] as const)("plays the system voice at the chosen speed on %s", async (os, rate) => {
  using _os = vi.spyOn(Platform, "OS", "get").mockReturnValue(os);
  vi.mocked(Speech.getAvailableVoicesAsync).mockResolvedValue([]);
  vi.mocked(Speech.speak).mockImplementation((_text, options) => options?.onDone?.());
  try {
    await readAloudController.start(`speed-${os}`, "reply", {
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider: "system",
      speed: 1.5,
    });
    expect(Speech.speak).toHaveBeenLastCalledWith(
      "reply.",
      expect.objectContaining({ rate: expect.closeTo(rate, 4) }),
    );
  } finally {
    readAloudController.stop();
  }
});

function mockSpeechPlaylist(started: () => void) {
  let revision = 0;
  type Intent =
    | { kind: "intent"; revision: number; requested: boolean }
    | { kind: "navigation"; direction: 1 };
  const listeners = new Set<(event: Intent) => void>();
  const playlist = {
    playbackRate: 1,
    setReadAloudPlayback(requested: boolean, version: number) {
      revision = version;
      if (requested) started();
    },
    setActiveForLockScreen: vi.fn(),
    setReadAloudDucking: vi.fn(),
    armReadAloud: vi.fn(),
    setReadAloudNavigation: vi.fn(),
    detachReadAloud: native.detach.mockResolvedValue(undefined),
    release() {},
    addListener(event: string, listener: (event: Intent) => void) {
      native.listen(event, listener);
      if (event === "readAloudStatus") listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
    intent(requested: boolean) {
      const event = { kind: "intent", revision, requested } as const;
      for (const listener of listeners) listener(event);
    },
  };
  vi.mocked(createAudioPlaylist).mockReturnValue(
    playlist as unknown as ReturnType<typeof createAudioPlaylist>,
  );
  return playlist;
}

it.each(["ios", "android"] as const)("syncs system controls on %s", async (os) => {
  using _os = vi.spyOn(Platform, "OS", "get").mockReturnValue(os);
  vi.mocked(File.downloadFileAsync).mockClear();
  const started = Promise.withResolvers<void>();
  const playing = Promise.withResolvers<void>();
  const unsubscribe = readAloudController.subscribe(() => {
    if (readAloudController.getSnapshot().status === "playing") playing.resolve();
  });
  using cleanup = new DisposableStack();
  cleanup.defer(() => {
    readAloudController.stop();
    unsubscribe();
  });
  const player = {
    play: vi.fn(() => started.resolve()),
    pause: vi.fn(),
    release: vi.fn(),
    setPlaybackRate: vi.fn(),
    setActiveForLockScreen: vi.fn(),
    addListener:
      vi.fn<(_event: string, listener: (status: Partial<AudioStatus>) => void) => void>(),
  };
  vi.mocked(createAudioPlayer).mockReturnValue(
    player as unknown as ReturnType<typeof createAudioPlayer>,
  );
  const playlist = mockSpeechPlaylist(started.resolve);
  const run = readAloudController.start("cloud", "reply", {
    ...DEFAULT_READ_ALOUD_SETTINGS,
    provider: "openrouter",
    speed: 1.25,
    environmentId: EnvironmentId.make("host"),
    backgroundPlayback: true,
  });
  await started.promise;
  await playing.promise;
  const rate = () =>
    os === "android" ? playlist.playbackRate : player.setPlaybackRate.mock.lastCall?.[0];
  expect(rate()).toBe(1.25);
  await readAloudController.setSpeed(1.5);
  expect(rate()).toBe(1.5);
  if (os === "android") {
    expect(createAudioPlaylist).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sources: [{ uri: "https://host.test/api/voice/synthesis/audio?token=stream" }],
      }),
    );
  } else {
    expect(createAudioPlayer).toHaveBeenLastCalledWith(
      "file:///cache/read-aloud-uuid.mp3",
      expect.anything(),
    );
  }
  expect(File.downloadFileAsync).toHaveBeenCalledTimes(os === "ios" ? 1 : 0);
  expect(startSpeechSynthesis).toHaveBeenLastCalledWith(
    expect.anything(),
    "openrouter",
    expect.objectContaining({ model: "server-model", speed: 1.25 }),
  );
  const lock = os === "android" ? playlist.setActiveForLockScreen : player.setActiveForLockScreen;
  const statusChanged = (status: Partial<AudioStatus>) => {
    if (os === "ios") player.addListener.mock.calls[0]![1](status);
    else if (status.playing || status.playbackState === "ready")
      playlist.intent(status.playing === true);
  };
  const pausedStatus = {
    currentTime: 1,
    duration: os === "android" ? 0 : 10,
    playbackState: "ready",
    playing: false,
    isLoaded: true,
    isBuffering: false,
    timeControlStatus: "paused",
  };
  statusChanged({
    ...pausedStatus,
    playbackState: "buffering",
    isBuffering: true,
    timeControlStatus: "waiting",
  });
  expect(readAloudController.getSnapshot().status).toBe("playing");
  statusChanged({
    ...pausedStatus,
    currentTime: pausedStatus.duration,
    playbackState: "ended",
  });
  expect(readAloudController.getSnapshot().status).toBe("playing");
  statusChanged(pausedStatus);
  expect(readAloudController.getSnapshot().status).toBe("paused");
  expect(lock.mock.lastCall?.[0]).toBe(true);
  const pausedRecorder = acquireAudioSession("recording");
  try {
    expect(lock).toHaveBeenLastCalledWith(false);
  } finally {
    await releaseAudioSession(pausedRecorder);
  }
  await readAloudController.resume();
  statusChanged(pausedStatus);
  const resumed = Promise.withResolvers<void>();
  const unsubscribeResume = readAloudController.subscribe(() => {
    if (readAloudController.getSnapshot().status === "playing") resumed.resolve();
  });
  cleanup.defer(unsubscribeResume);
  statusChanged({ playing: true, isLoaded: true });
  await resumed.promise;
  const recorder = acquireAudioSession("recording");
  try {
    expect(lock).toHaveBeenLastCalledWith(false);
  } finally {
    readAloudController.stop();
    await run;
    await releaseAudioSession(recorder);
    unsubscribe();
  }
});

it("keeps a reply resumable when recording takes focus while playback activates", async () => {
  // Android changes the rate of a stream; an iOS stream reads again instead.
  using _os = vi.spyOn(Platform, "OS", "get").mockReturnValue("android");
  const activating = Promise.withResolvers<void>();
  const activated = Promise.withResolvers<void>();
  vi.mocked(setAudioModeAsync).mockImplementationOnce(async () => {
    activating.resolve();
    await activated.promise;
  });
  const playlist = mockSpeechPlaylist(() => {});
  const settled = Promise.withResolvers<string>();
  const unsubscribe = readAloudController.subscribe(() => {
    const { status } = readAloudController.getSnapshot();
    if (status === "playing" || status === "error") settled.resolve(status);
  });
  void readAloudController.start("cloud", "reply", {
    ...DEFAULT_READ_ALOUD_SETTINGS,
    provider: "xai",
    speed: 1.25,
    environmentId: EnvironmentId.make("host"),
  });
  await activating.promise;
  const recorder = acquireAudioSession("recording");
  try {
    expect(readAloudController.getSnapshot().status).toBe("paused");
    activated.resolve();
    await readAloudController.resume();
    expect(await settled.promise).toBe("playing");
    // The provider made this audio at 1.25×, so 1.5× plays it 1.2 times as fast.
    expect(playlist.playbackRate).toBe(1);
    await readAloudController.setSpeed(1.5);
    expect(playlist.playbackRate).toBe(1.2);
  } finally {
    unsubscribe();
    readAloudController.stop();
    await releaseAudioSession(recorder);
  }
});

it("cancels Android default speech while the native engine initializes", async () => {
  using _os = vi.spyOn(Platform, "OS", "get").mockReturnValue("android");
  const loading = Promise.withResolvers<void>();
  const initialized = Promise.withResolvers<Speech.Voice[]>();
  vi.mocked(Speech.getAvailableVoicesAsync).mockClear();
  vi.mocked(Speech.getAvailableVoicesAsync).mockImplementationOnce(() => {
    loading.resolve();
    return initialized.promise;
  });
  vi.mocked(Speech.speak).mockClear();
  const run = readAloudController.start("android", "reply", {
    ...DEFAULT_READ_ALOUD_SETTINGS,
    provider: "system",
    voice: "",
  });
  expect(Speech.getAvailableVoicesAsync).toHaveBeenCalled();
  await loading.promise;
  readAloudController.stop();
  initialized.resolve([]);
  await run;
  expect(Speech.speak).not.toHaveBeenCalled();
});

it.each(["system", "xai"] as const)(
  "keeps %s silent when backgrounded during activation",
  async (provider) => {
    using state = vi.spyOn(AppState, "currentState", "get").mockReturnValue("active");
    const activating = Promise.withResolvers<void>();
    const activated = Promise.withResolvers<void>();
    vi.mocked(setAudioModeAsync).mockImplementationOnce(async () => {
      activating.resolve();
      await activated.promise;
    });
    const play = vi.fn();
    vi.mocked(Speech.speak).mockClear();
    const player = {
      play,
      pause: vi.fn(),
      release: vi.fn(),
      addListener: vi.fn(),
      setActiveForLockScreen: vi.fn(),
    };
    vi.mocked(createAudioPlayer).mockReturnValue(
      player as unknown as ReturnType<typeof createAudioPlayer>,
    );
    const paused = Promise.withResolvers<void>();
    const unsubscribe = readAloudController.subscribe(() => {
      if (["paused", "playing"].includes(readAloudController.getSnapshot().status))
        paused.resolve();
    });
    const run = readAloudController.start("activation", "reply", {
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider,
      environmentId: EnvironmentId.make("host"),
      backgroundPlayback: false,
    });
    try {
      await activating.promise;
      state.mockReturnValue("background");
      activated.resolve();
      await paused.promise;
      expect(play).not.toHaveBeenCalled();
      expect(Speech.speak).not.toHaveBeenCalled();
    } finally {
      readAloudController.stop();
      await run;
      unsubscribe();
    }
  },
);

it("reads an iOS stream again from the current word at a new speed", async () => {
  const player = {
    play: vi.fn(),
    pause: vi.fn(),
    release: vi.fn(),
    setPlaybackRate: vi.fn(),
    setActiveForLockScreen: vi.fn(),
    addListener: vi.fn(),
  };
  vi.mocked(createAudioPlayer).mockReturnValue(
    player as unknown as ReturnType<typeof createAudioPlayer>,
  );
  const playing = Promise.withResolvers<void>();
  const unsubscribe = readAloudController.subscribe(() => {
    if (readAloudController.getSnapshot().status === "playing") playing.resolve();
  });
  const restarted = Promise.withResolvers<unknown>();
  try {
    const run = readAloudController.start("stream", "reply", {
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider: "xai",
      speed: 1.25,
      environmentId: EnvironmentId.make("host"),
    });
    await playing.promise;
    const synthesize = vi.mocked(startSpeechSynthesis).getMockImplementation()!;
    vi.mocked(startSpeechSynthesis).mockImplementationOnce((_prepared, _provider, request) => {
      restarted.resolve(request);
      return synthesize(_prepared, _provider, request);
    });
    void readAloudController.setSpeed(1.5);
    expect(await restarted.promise).toMatchObject({ speed: 1.5 });
    expect(player.setPlaybackRate).not.toHaveBeenCalled();
    readAloudController.stop();
    await run;
  } finally {
    unsubscribe();
    readAloudController.stop();
  }
});

it("keeps its place on a speed change when the Android engine reports no word ranges", async () => {
  using _os = vi.spyOn(Platform, "OS", "get").mockReturnValue("android");
  vi.useFakeTimers();
  vi.mocked(Speech.getAvailableVoicesAsync).mockResolvedValue([]);
  // An engine that speaks its queue at 10 characters a second and never calls onBoundary.
  let queueEnds = 0;
  let speaking: ReturnType<typeof setTimeout>[] = [];
  vi.mocked(Speech.speak).mockImplementation((text, options) => {
    const starts = Math.max(queueEnds, Date.now());
    queueEnds = starts + text.length * 100;
    speaking.push(
      setTimeout(() => options?.onStart?.(), starts - Date.now()),
      setTimeout(() => options?.onDone?.(), queueEnds - Date.now()),
    );
  });
  vi.mocked(Speech.stop).mockImplementation(async () => {
    for (const timer of speaking) clearTimeout(timer);
    speaking = [];
    queueEnds = 0;
  });
  const sentences = ["one", "two", "three", "four"].map(
    (number) => `This is sentence number ${number} of the reply.`,
  );
  try {
    void readAloudController.start("no-ranges", sentences.join(" "), {
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider: "system",
      speed: 1,
    });
    // Into the third sentence.
    await vi.advanceTimersByTimeAsync(11_000);
    expect(readAloudController.getSnapshot().status).toBe("playing");
    vi.mocked(Speech.speak).mockClear();
    void readAloudController.setSpeed(1.5);
    await vi.advanceTimersByTimeAsync(100);
    expect(Speech.speak).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ rate: 1.5 }),
    );
    expect(vi.mocked(Speech.speak).mock.calls[0]![0]).not.toContain("number one");
  } finally {
    readAloudController.stop();
    vi.mocked(Speech.speak).mockReset();
    vi.mocked(Speech.stop).mockReset().mockResolvedValue(undefined);
    vi.useRealTimers();
  }
});

describe("Android speech ownership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Platform, "OS", "get").mockReturnValue("android");
    native.controls = true;
  });
  afterEach(() => {
    readAloudController.stop();
    native.controls = false;
    registry.reset();
    vi.restoreAllMocks();
  });
  const changes = {
    connection: () => registry.set(connection, Option.some({ ...prepared })),
    permission: () => registry.set(permission, false),
    credential: () => registry.set(voiceCatalogCredentialRevision(host), 1),
    preferences: () => registry.set(preferences, AsyncResult.success({})),
  };
  const settings = { ...playbackSettings(host, undefined, choice), projectId: project };
  it.each(Object.entries(changes))(
    "blocks a send when %s changes during gateway authentication",
    async (_, revoke) => {
      const entered = Promise.withResolvers<void>();
      const gate = Promise.withResolvers<void>();
      const checked = Promise.withResolvers<void>();
      native.authorize.mockImplementationOnce(() => {
        entered.resolve();
        return gate.promise;
      });
      native.checked.mockImplementationOnce(checked.resolve);
      const run = readAloudController.start("item", "Read me", settings);
      await entered.promise;
      revoke();
      gate.resolve();
      await checked.promise;
      await run;
      expect(native.send).not.toHaveBeenCalled();
      expect(native.remove).toHaveBeenCalledOnce();
      expect(readAloudController.getSnapshot().status).toBe("error");
    },
  );
  it.each(Object.entries(changes))(
    "revokes a playing stream on %s change and detaches before deletion",
    async (_, revoke) => {
      const playing = Promise.withResolvers<void>();
      const detach = Promise.withResolvers<void>();
      const removed = Promise.withResolvers<void>();
      native.authorize.mockResolvedValueOnce(undefined);
      native.send.mockImplementationOnce(
        () =>
          new Response(
            new ReadableStream({
              start(stream) {
                stream.enqueue(new Uint8Array([1]));
              },
            }),
            { headers: { "content-type": "audio/mpeg" } },
          ),
      );
      mockSpeechPlaylist(playing.resolve);
      native.detach.mockReturnValueOnce(detach.promise);
      native.remove.mockImplementationOnce(removed.resolve);
      const run = readAloudController.start("item", "Read me", settings);
      await playing.promise;
      revoke();
      await run;
      expect(readAloudController.getSnapshot().status).toBe("error");
      expect(native.detach).toHaveBeenCalledOnce();
      expect(native.remove).not.toHaveBeenCalled();
      detach.resolve();
      await removed.promise;
    },
  );
  it("ignores focus granted after system speech has stopped", async () => {
    const entered = Promise.withResolvers<void>();
    const focus = Promise.withResolvers<boolean>();
    native.begin.mockImplementationOnce(() => {
      entered.resolve();
      return focus.promise;
    });
    const run = readAloudController.start(
      "item",
      "Read me",
      playbackSettings(host, undefined, { provider: "system", voice: "", model: "" }),
    );
    await entered.promise;
    readAloudController.stop();
    focus.resolve(true);
    await run;
    expect(vi.mocked(Speech.speak)).not.toHaveBeenCalled();
    expect(native.end).toHaveBeenCalledOnce();
    expect(native.unsubscribe).toHaveBeenCalledOnce();
  });

  it("previews an unsaved voice but rejects a replaced connection and stale navigation", async () => {
    changes.preferences();
    const playing = Promise.withResolvers<void>();
    native.authorize.mockResolvedValueOnce(undefined);
    native.send.mockImplementationOnce(
      () => new Response(new Uint8Array([1]), { headers: { "content-type": "audio/mpeg" } }),
    );
    mockSpeechPlaylist(playing.resolve);
    native.detach.mockResolvedValueOnce(undefined);
    const run = readAloudController.start("item", "Read me. Next sentence.", {
      ...settings,
      previewConnection: prepared,
    });
    await playing.promise;
    const listeners = native.listen.mock.calls.filter(([name]) => name === "readAloudStatus");
    changes.connection();
    await run;
    expect(readAloudController.getSnapshot().status).toBe("error");
    using seek = vi.spyOn(readAloudController, "seek");
    const started = Promise.withResolvers<void>();
    native.begin.mockResolvedValueOnce(true);
    vi.mocked(Speech.speak).mockImplementationOnce(() => started.resolve());
    const replacement = readAloudController.start(
      "item",
      "Different. New.",
      playbackSettings(host, undefined, { provider: "system", voice: "", model: "" }),
    );
    await started.promise;
    for (const [, listener] of listeners) listener({ kind: "navigation", direction: 1 });
    expect(seek).not.toHaveBeenCalled();
    readAloudController.stop();
    await replacement;
  });
  it("checks a legacy server voice before sending any text", async () => {
    changes.preferences();
    native.authorize.mockResolvedValueOnce(undefined);
    native.send.mockImplementationOnce(() =>
      Response.json({
        provider: "elevenlabs",
        configured: true,
        voiceId: "replaced",
      }),
    );
    await readAloudController.start(
      "legacy",
      "Read me",
      playbackSettings(host, undefined, undefined, "original"),
    );
    expect(native.send).toHaveBeenCalledOnce();
    expect(readAloudController.getSnapshot().status).toBe("error");
    expect(startSpeechSynthesis).not.toHaveBeenCalled();
  });

  it("does not start a disabled voice", async () => {
    await readAloudController.start(
      "item",
      "Read me",
      playbackSettings(host, undefined, { provider: "off", voice: "", model: "" }),
    );
    expect(readAloudController.getSnapshot().status).toBe("idle");
    expect(native.authorize).not.toHaveBeenCalled();
    expect(native.begin).not.toHaveBeenCalled();
  });
});
