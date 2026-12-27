import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { resetVoiceInputGlobalsForTests } from "../../../../../../packages/client-runtime/src/voice-input/controller";
import { VoiceInputSession } from "../../voice-input/voiceInputSession";
import { savedRecordingFor } from "../core/savedRecording";
import { cancelVoiceInput, captureVoiceInput, saveVoiceInput } from "./captureVoiceInput";
import { createSavedRecordings, type RecordingFiles } from "./savedRecordings";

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
    advance: (ms: number) => {
      now += ms;
    },
    breakManifests: () => {
      failManifests = true;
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
});
