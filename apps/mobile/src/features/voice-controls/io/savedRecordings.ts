import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";

import { recoverRecording, SavedRecording, type RecordingAudio } from "../core/savedRecording";

const byAge = (left: SavedRecording, right: SavedRecording) => left.startedAt - right.startedAt;
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(SavedRecording));

export interface AssistantAudio {
  readonly id: string;
  readonly token: string;
  readonly commandId: string;
  readonly messageId: string;
  readonly startedAt: number;
  readonly durationMs: number;
  readonly uri: string;
  readonly wakeWord: string;
  readonly assistant: boolean;
  readonly target?: ScopedThreadRef;
  readonly project?: string;
}

export interface RecordingFiles {
  readonly readManifest: (id: string) => string;
  readonly manifests: () => ReadonlyArray<{ readonly id: string; readonly json: string }>;
  readonly writeManifest: (id: string, json: string) => void;
  readonly deleteManifest: (id: string) => void;
  /** Finds the audio even when the app died between moving it and recording where it went. */
  readonly audio: (id: string, uri: string) => RecordingAudio | null;
  /** Moves the audio out of the recorder's reach and returns where it is now. */
  readonly keepAudio: (id: string, uri: string) => string;
  readonly deleteAudio: (uri: string) => void;
}

/** Recordings made in read mode, on disk from their first second until their message is sent. */
export function createSavedRecordings(
  files: RecordingFiles,
  ports: { readonly newId: () => string; readonly now: () => number },
) {
  let recordings: ReadonlyArray<SavedRecording> | null = null;
  const listeners = new Set<() => void>();

  const attempt = <T>(operation: () => T): T | undefined => {
    try {
      return operation();
    } catch {
      return undefined;
    }
  };
  const load = () => {
    if (recordings) return recordings;
    const recovered: SavedRecording[] = [];
    for (const { id, json } of attempt(files.manifests) ?? []) {
      const stored = attempt(() => decode(json));
      const audio = stored && attempt(() => files.audio(stored.id, stored.uri));
      const usable = stored && recoverRecording(stored, audio ?? null);
      if (!usable) {
        // An unreadable manifest may belong to a newer version; only an empty one is spent.
        if (stored && audio !== undefined) attempt(() => files.deleteManifest(id));
        continue;
      }
      if (usable === stored) {
        recovered.push(audio && audio.uri !== usable.uri ? { ...usable, uri: audio.uri } : usable);
        continue;
      }
      const found = audio?.uri ?? usable.uri;
      const kept = attempt(() => files.keepAudio(usable.id, found)) ?? found;
      const saved = { ...usable, uri: kept };
      attempt(() => files.writeManifest(saved.id, JSON.stringify(saved)));
      recovered.push(saved);
    }
    recordings = recovered.sort(byAge);
    return recordings;
  };
  const publish = (next: ReadonlyArray<SavedRecording>) => {
    recordings = next;
    for (const listener of listeners) listener();
  };
  const put = (recording: SavedRecording) => {
    const others = load().filter((entry) => entry.id !== recording.id);
    // A full disk must not lose a recording this process can still send.
    attempt(() => files.writeManifest(recording.id, JSON.stringify(recording)));
    publish([...others, recording].sort(byAge));
  };
  const update = (id: string, change: (current: SavedRecording) => Partial<SavedRecording>) => {
    const current = load().find((entry) => entry.id === id);
    if (current) put({ ...current, ...change(current) });
  };

  return {
    getSnapshot: load,
    /** The recorder must not delete audio a saved recording still points at. */
    owns: (uri: string) => load().some((entry) => entry.uri === uri),
    get: (id: string) => load().find((entry) => entry.id === id),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    adopt(target: ScopedThreadRef, file: AssistantAudio) {
      const { id, startedAt, durationMs, wakeWord } = file;
      const previous = load().find((entry) => entry.id === id);
      const saved: SavedRecording = previous ?? {
        id,
        environmentId: target.environmentId,
        threadId: target.threadId,
        ...(file.assistant ? { assistant: wakeWord ? { wakeWord } : {} } : {}),
        startedAt,
        durationMs,
        uri: file.uri,
        state: "saved",
        commandId: CommandId.make(file.commandId),
        messageId: MessageId.make(file.messageId),
      };
      // The first manifest must survive a crash on either side of the move.
      const verify = () => {
        const stored = decode(files.readManifest(id));
        if (
          stored.id !== id ||
          stored.commandId !== saved.commandId ||
          stored.messageId !== saved.messageId
        )
          return null;
        const audio = files.audio(id, stored.uri);
        return audio && audio.bytes > 44 ? { ...stored, uri: audio.uri } : null;
      };
      if (!previous) files.writeManifest(id, JSON.stringify(saved));
      const source = verify();
      if (!source) return false;
      const uri = attempt(() => files.keepAudio(id, source.uri));
      if (!uri) return false;
      const updated =
        uri === source.uri ||
        attempt(() => {
          files.writeManifest(id, JSON.stringify({ ...source, uri }));
          return true;
        });
      const found = verify();
      if (!found) return false;
      publish([...load().filter((entry) => entry.id !== id), found].sort(byAge));
      return updated === true;
    },
    begin(target: ScopedThreadRef, uri: string, assistant?: SavedRecording["assistant"]) {
      const id = ports.newId();
      put({
        id,
        ...(assistant ? { assistant } : {}),
        environmentId: target.environmentId,
        threadId: target.threadId,
        uri,
        startedAt: ports.now(),
        durationMs: 0,
        state: "recording",
        commandId: CommandId.make(ports.newId()),
        messageId: MessageId.make(ports.newId()),
      });
      return id;
    },
    finish(id: string, uri: string) {
      const kept = attempt(() => files.keepAudio(id, uri)) ?? uri;
      update(id, ({ startedAt }) => ({
        uri: kept,
        state: "saved",
        durationMs: Math.max(0, ports.now() - startedAt),
      }));
    },
    setTranscript: (id: string, transcript: string) => update(id, () => ({ transcript })),
    /** The server refused this command for good, and replays that refusal for the same id. */
    renewCommand: (id: string) => update(id, () => ({ commandId: CommandId.make(ports.newId()) })),
    remove(id: string) {
      const recording = load().find((entry) => entry.id === id);
      if (!recording) return;
      attempt(() => files.deleteManifest(id));
      attempt(() => files.deleteAudio(recording.uri));
      publish(load().filter((entry) => entry.id !== id));
    },
  };
}

export type SavedRecordings = ReturnType<typeof createSavedRecordings>;
