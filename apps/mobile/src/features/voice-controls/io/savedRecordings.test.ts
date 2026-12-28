import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { resetVoiceInputGlobalsForTests } from "../../../../../../packages/client-runtime/src/voice-input/controller";
import { VoiceInputSession } from "../../voice-input/voiceInputSession";
import { savedRecordingFor } from "../core/savedRecording";
import { cancelVoiceInput, captureVoiceInput, saveVoiceInput } from "./captureVoiceInput";
import { bindInstantLaunch } from "../assistant/instantLaunch";
import { createAssistantRecovery } from "./assistantRecovery";
import { createVoiceRecording } from "@t3tools/client-runtime/voice-controls/voiceRecording";
import { createSavedRecordings, type RecordingFiles, type AssistantAudio } from "./savedRecordings";

const target = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};
const recorded = "file:///recorder/voice.aac";

function phone() {
  const manifests = new Map<string, string>();
  const audio = new Map<string, { bytes: number; modifiedAt: number }>();
  let now = 1_000;
  let nextId = 0;
  let failManifests = false;
  const keptUri = (id: string) => `file:///kept/${id}.aac`;
  const files: RecordingFiles = {
    readManifest: (id) => manifests.get(id)!,
    manifests: () => [...manifests].map(([id, json]) => ({ id, json })),
    writeManifest(id, json) {
      if (failManifests) throw new Error("disk full");
      manifests.set(id, json);
    },
    deleteManifest: (id) => void manifests.delete(id),
    audio(id, uri) {
      const found = [uri, keptUri(id)].find((candidate) => audio.has(candidate));
      return found ? { uri: found, ...audio.get(found)! } : null;
    },
    keepAudio(id, uri) {
      const file = audio.get(uri);
      if (!file) throw new Error("missing audio");
      audio.delete(uri);
      audio.set(keptUri(id), file);
      return keptUri(id);
    },
    deleteAudio: (uri) => void audio.delete(uri),
  };
  return {
    manifests,
    audio,
    files,
    advance: (ms: number) => {
      now += ms;
    },
    breakManifests: (fail = true) => {
      failManifests = fail;
    },
    // A new store over the same files is a new app process.
    open: () => createSavedRecordings(files, { newId: () => `id-${++nextId}`, now: () => now }),
  };
}

function recorder(device: ReturnType<typeof phone>, recordings: ReturnType<typeof device.open>) {
  resetVoiceInputGlobalsForTests();
  let releases = 0;
  const session = new VoiceInputSession({
    recorder: {
      uri: recorded,
      prepareToRecordAsync: async () => {},
      record: () => void device.audio.set(recorded, { bytes: 64, modifiedAt: 0 }),
      stop: async () => {},
    },
    canStart: (rawAudio) => !rawAudio,
    getTranscriber: () => null,
    requestPermission: async () => ({ granted: true, canAskAgain: true }),
    configureRecording: async () => {},
    releaseRecording: async () => {
      releases++;
    },
    deleteRecording(uri) {
      if (!recordings.owns(uri)) device.audio.delete(uri);
    },
    sampleRecording: () => null,
    publishAudioLevels: () => {},
    keepAwake: () => () => {},
  });
  const abort = new AbortController();
  const started = Promise.withResolvers<void>();
  const result = captureVoiceInput({
    session,
    recordings,
    owner: "owner",
    target,
    signal: abort.signal,
    allowBackground: () => false,
    onStarted: started.resolve,
  });
  return { session, abort, result, started: started.promise, releases: () => releases };
}

describe("saved voice recordings", () => {
  it.each(["background", "ended by the app", "sent"] as const)(
    "keeps the audio on disk when a recording is %s",
    async (cause) => {
      const device = phone();
      const recordings = device.open();
      const run = recorder(device, recordings);
      await run.started;
      device.advance(65_000);
      if (cause === "background") await run.session.controller.appMovedToBackground();
      else if (cause === "sent") await run.session.controller.stop();
      else await saveVoiceInput(run.session, "owner");
      const captured = await run.result;
      expect(captured?.interrupted).toBe(cause !== "sent");
      const saved = savedRecordingFor(device.open().getSnapshot(), target);
      expect(saved).toMatchObject({ id: captured?.id, state: "saved", durationMs: 65_000 });
      expect([...device.audio.keys()]).toEqual([saved?.uri]);
    },
  );

  it("deletes the audio only when the recording is cancelled", async () => {
    const device = phone();
    const recordings = device.open();
    const run = recorder(device, recordings);
    await run.started;
    run.abort.abort();
    await cancelVoiceInput(run.session, "owner");
    expect(await run.result).toBeNull();
    expect(recordings.getSnapshot()).toEqual([]);
    expect(device.manifests.size).toBe(0);
  });

  it("recovers a recording the app died in, with the ids of its first attempt", async () => {
    const device = phone();
    const first = device.open();
    device.audio.set(recorded, { bytes: 64, modifiedAt: 31_000 });
    const id = first.begin(target, recorded);
    const { commandId, messageId } = first.get(id)!;
    const second = device.open();
    expect(savedRecordingFor(second.getSnapshot(), target)).toMatchObject({
      id,
      commandId,
      messageId,
      state: "saved",
      durationMs: 30_000,
    });
    second.setTranscript(id, "message");
    expect(device.open().get(id)).toMatchObject({ transcript: "message", commandId, messageId });
    second.remove(id);
    expect(device.audio.size).toBe(0);
    expect(device.open().getSnapshot()).toEqual([]);
  });

  it("keeps a finished recording usable when the disk is full", async () => {
    const device = phone();
    const recordings = device.open();
    device.breakManifests();
    const run = recorder(device, recordings);
    await run.started;
    await run.session.controller.stop();
    const captured = await run.result;
    expect(device.audio.has(recordings.get(captured!.id)!.uri)).toBe(true);
  });

  it("plays the actual file after a rename followed by a failed manifest update", () => {
    const device = phone();
    const store = device.open();
    device.audio.set(recorded, { bytes: 64, modifiedAt: 31_000 });
    const id = store.begin(target, recorded, { wakeWord: "Hello" });
    store.finish(id, recorded);
    const saved = store.get(id)!;
    device.manifests.set(id, JSON.stringify({ ...saved, uri: recorded }));
    device.breakManifests();
    for (const restart of [device.open(), device.open()]) {
      const recovered = savedRecordingFor(restart.getSnapshot(), target)!;
      expect(device.audio.has(recovered.uri)).toBe(true);
      expect(recovered).toEqual(saved);
    }
  });
});

const file: AssistantAudio = {
  id: "take",
  token: "first",
  commandId: "command",
  messageId: "message",
  uri: "file:///voice-recordings/inbox-example.wav",
  startedAt: 123,
  durationMs: 200,
  wakeWord: "Hello",
  assistant: true,
  target,
};

function inbox(device: ReturnType<typeof phone>, audio = file) {
  let held: string | null = audio.token;
  let adopted = false;
  const results: boolean[] = [];
  let scans = 0;
  device.audio.set(audio.uri, { bytes: 64, modifiedAt: 31_000 });
  return {
    results,
    async recoverAssistantAudio(project: string | null) {
      scans++;
      if (held || adopted || (audio.project ?? null) !== project) return [];
      held = String(scans);
      return [{ ...audio, token: held }];
    },
    finishAssistantAudio(id: string, token: string, success: boolean) {
      if (id !== audio.id || token !== held) return false;
      results.push(success);
      held = null;
      adopted = success;
      return true;
    },
  };
}

describe("Android assistant recording handoff", () => {
  it("keeps the inbox source through a full disk and reclaims it locally without a project", async () => {
    const device = phone();
    const bridge = inbox(device);
    const store = device.open();
    const recovery = createAssistantRecovery(bridge, store);
    device.breakManifests();
    expect(recovery.retain(file, target)).toBe(false);
    expect([...device.audio.keys()]).toEqual([file.uri]);
    expect(device.open().getSnapshot()).toEqual([]);
    device.breakManifests(false);
    await recovery.threads();
    await recovery.threads();
    expect(bridge.results).toEqual([false, true]);
    const saved = store.get(file.id)!;
    expect(saved).toMatchObject({
      ...target,
      state: "saved",
      commandId: "command",
      messageId: "message",
      assistant: { wakeWord: "Hello" },
    });
    expect(device.open().getSnapshot()).toEqual([saved]);
    expect([...device.audio.keys()]).toEqual([saved.uri]);
    const events: string[] = [];
    const send = () =>
      createVoiceRecording().deliver(
        {
          access: () => ({
            target,
            connected: true,
            authorized: true,
            focused: true,
            blocked: false,
          }),
          resume: async () => {},
          transcribe: async () => {
            events.push("transcribe");
            return "text";
          },
          send: async () => {
            events.push("send");
            return true;
          },
          sent: store.remove,
          progress: () => {},
          failed: () => {
            throw new Error("unexpected failure");
          },
          finished: () => {},
        },
        saved.id,
      );
    expect(events).toEqual([]);
    await send();
    expect(events).toEqual(["transcribe", "send"]);
    expect(device.open().getSnapshot()).toEqual([]);
  });

  it("releases a failed project claim and restores its wake word in a new store", async () => {
    const device = phone();
    const { target: _target, ...receipt } = file;
    const projectFile = { ...receipt, project: "project" };
    const bridge = inbox(device, projectFile);
    device.breakManifests();
    expect(createAssistantRecovery(bridge, device.open()).retain(projectFile, target)).toBe(false);
    const store = device.open();
    const recovery = createAssistantRecovery(bridge, store);
    let active = false;
    recovery.attach({ key: "project", ready: () => active, target: async () => target });
    await recovery.projects();
    expect(store.getSnapshot()).toEqual([]);
    active = true;
    device.breakManifests(false);
    await recovery.projects();
    await recovery.projects();
    expect(bridge.results).toEqual([false, true]);
    expect(store.getSnapshot()).toMatchObject([
      { ...target, assistant: { wakeWord: "Hello" }, state: "saved" },
    ]);
  });

  it("retains a single playable copy after rename when updating its manifest fails", async () => {
    const device = phone();
    const bridge = inbox(device);
    const store = device.open();
    const move = device.files.keepAudio;
    const files = {
      ...device.files,
      keepAudio(id: string, uri: string) {
        const result = move(id, uri);
        device.breakManifests();
        return result;
      },
    };
    const moving = createSavedRecordings(files, { newId: () => "unused", now: () => 0 });
    const recovery = createAssistantRecovery(bridge, moving);
    expect(recovery.retain(file, target)).toBe(false);
    await recovery.threads();
    expect(bridge.results).toEqual([false, true]);
    for (const recordings of [moving, store, device.open()]) {
      expect([...device.audio.keys()]).toEqual([recordings.get(file.id)?.uri]);
    }
  });

  it("releases the claim on teardown even while the target is unresolved", async () => {
    const controller = new AbortController();
    const selecting = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<typeof target>();
    const events: string[] = [];
    const result = bindInstantLaunch(
      {
        id: 2,
        session: "session",
        project: "project",
        mode: "sentence",
        fresh: true,
        locked: true,
        captured: true,
      },
      {
        signal: controller.signal,
        current: () => true,
        claim: async () => file,
        target: () => {
          selecting.resolve();
          return pending.promise;
        },
        retain: (_, ref) => {
          events.push(ref ? "adopt" : "release");
          return false;
        },
        activate: () => events.push("activate"),
      },
    );
    await selecting.promise;
    controller.abort();
    expect(events).toEqual(["release"]);
    pending.resolve(target);
    await result;
    expect(events).toEqual(["release"]);
  });

  it("coalesces a second notification and bounds retries while the disk stays full", async () => {
    const device = phone();
    const bridge = inbox(device);
    const started = Promise.withResolvers<void>();
    const scan = Promise.withResolvers<AssistantAudio[]>();
    let scans = 0;
    const recovery = createAssistantRecovery(
      {
        ...bridge,
        async recoverAssistantAudio(project) {
          if (++scans === 1) {
            started.resolve();
            return scan.promise;
          }
          return bridge.recoverAssistantAudio(project);
        },
      },
      device.open(),
    );
    device.breakManifests();
    const active = recovery.threads();
    await started.promise;
    expect(recovery.threads()).toBe(active);
    scan.resolve([file]);
    await active;
    expect(scans).toBe(3);
    expect(bridge.results).toEqual([false, false, false]);
    expect([...device.audio.keys()]).toEqual([file.uri]);
  });

  it.each(["capturing", "before readiness", "claim", "target", "adoption", "success"])(
    "only activates a current launch with adopted audio (%s)",
    async (step) => {
      let valid = step !== "before readiness";
      const events: string[] = [];
      const launch = {
        id: 1,
        session: "session",
        project: "project",
        mode: "record" as const,
        fresh: true,
        locked: false,
        captured: step !== "capturing",
      };
      await bindInstantLaunch(launch, {
        signal: new AbortController().signal,
        current: () => valid,
        claim: async () => {
          events.push("claim");
          if (step === "claim") valid = false;
          return file;
        },
        target: async () => {
          events.push("target");
          if (step === "target") valid = false;
          return target;
        },
        retain: (_, ref) => {
          events.push(ref ? "adopt" : "release");
          return step !== "adoption";
        },
        activate: (_, request) => events.push("activate:" + request.recordingId),
      });
      expect(events).toEqual(
        step === "success"
          ? ["claim", "target", "adopt", "activate:take"]
          : step === "adoption"
            ? ["claim", "target", "adopt"]
            : step === "target"
              ? ["claim", "target", "release"]
              : step === "claim"
                ? ["claim", "release"]
                : [],
      );
    },
  );
});
