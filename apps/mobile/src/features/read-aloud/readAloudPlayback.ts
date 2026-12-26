import type { ScopedThreadRef } from "@t3tools/contracts";
import {
  insertPlaylistItem,
  playlistRequestWindow,
} from "@t3tools/voice-kit/audio-playlist-admission";
import type { PlaylistItem } from "@t3tools/voice-kit/audio-playlist-types";
import { TtsRequestQueue, type SchedulePlaybackTask } from "@t3tools/voice-kit/tts-request-queue";
import { ReadAloudFailure, readAloudFailure, validateReadAloudMp3 } from "./readAloudFailure";
import type { ReadAloudOutput } from "./readAloudController";
import type { ReadAloudCapture } from "./readAloudDiagnostic";
import type { ReadAloudSegment } from "./readAloudText";

export type ReadAloudNativeEvent =
  | { kind: "intent"; requested: boolean; revision: number }
  | {
      kind: "state";
      revision: number;
      uri: string | null;
      ended: boolean;
      failed: boolean;
      playing?: boolean;
    };
export type ReadAloudNative = {
  add(uri: string): void;
  select(index: number): void;
  remove(index: number): Promise<void>;
  requestPlay(requested: boolean, revision: number): void;
  continueRequested(): void;
  listen(listener: (event: ReadAloudNativeEvent) => void): () => void;
  detach(): Promise<void>;
};
export type ReadAloudFile = { readonly uri: string; remove(): void };
export type ReadAloudStreamFile = ReadAloudFile & {
  append(bytes: Uint8Array): Promise<void>;
  finish(): Promise<void>;
};
export type ReadAloudStreamConsumer = (
  text: ReadAloudSegment["text"],
  signal: AbortSignal,
  canSend: () => boolean,
  append: (bytes: Uint8Array) => Promise<void>,
) => Promise<void>;
export type ReadAloudPlaybackState = {
  readonly requested: boolean;
  readonly previous: boolean;
  readonly next: boolean;
  readonly waiting: boolean;
  readonly rateLimited: boolean;
  readonly currentText?: string;
  readonly index?: number;
  readonly count?: number;
};
type Entry = PlaylistItem & {
  segment: ReadAloudSegment;
  abort: AbortController;
  file?: ReadAloudFile;
  playingReported?: boolean;
};

export function createReadAloudPlayback(ports: {
  readonly generation: string;
  readonly capture?: ReadAloudCapture;
  readonly ref: ScopedThreadRef;
  readonly provider: string;
  readonly native: ReadAloudNative;
  readonly owns: () => boolean;
  readonly canRequest: () => boolean;
  readonly synthesize: (
    text: string,
    signal: AbortSignal,
    canSend: () => boolean,
  ) => Promise<Uint8Array>;
  readonly stream?: ReadAloudStreamConsumer | undefined;
  readonly openStream?: () => Promise<ReadAloudStreamFile>;
  readonly validateAudio?: (bytes: Uint8Array) => void;
  readonly write: (bytes: Uint8Array) => Promise<ReadAloudFile>;
  readonly now: () => number;
  readonly schedule: SchedulePlaybackTask;
  readonly changed: (state: ReadAloudPlaybackState) => void;
  readonly failed: (
    failure: ReturnType<typeof readAloudFailure>,
    unplayed: readonly ReadAloudSegment[],
  ) => void;
}) {
  const entries: Entry[] = [];
  const attached: Entry[] = [];
  const files = new Set<ReadAloudFile>();
  const cycle = { kind: "automatic" } as const;
  let cursor = 0;
  let requested = true;
  let held = false;
  let clearInProgress = false;
  let revision = 0;
  let bytesWritten = 0;
  let rateLimited = false;
  let closed = false;
  let mutation = Promise.resolve();
  let disposed: Promise<void> | undefined;
  let selected: Entry | undefined;
  let editing = false;
  let lastState = "";
  const owns = () => !closed && ports.owns();
  const usable = (entry: Entry, signal?: AbortSignal) =>
    owns() && !entry.abort.signal.aborted && !signal?.aborted;
  const publish = () => {
    if (!owns()) return;
    const current = entries[cursor];
    const currentText = selected?.file ? selected.segment.text : undefined;
    const state: ReadAloudPlaybackState = {
      ...(currentText === undefined ? {} : { currentText }),
      ...(current === undefined ? {} : { index: cursor, count: entries.length }),
      requested,
      previous: entries[cursor - 1]?.file !== undefined,
      next: entries[cursor + 1]?.file !== undefined,
      waiting: current !== undefined && current.file === undefined,
      rateLimited,
    };
    const key = JSON.stringify(state);
    if (key !== lastState) {
      lastState = key;
      ports.changed(state);
    }
  };
  const fail = (error: unknown) => {
    if (!owns()) return;
    const unplayed = entries
      .slice(cursor)
      .filter((entry) => !entry.abort.signal.aborted)
      .map((entry) => entry.segment);
    ports.failed(readAloudFailure(error), unplayed);
  };
  const queue = new TtsRequestQueue(
    () => {
      const ownership = owns();
      const canRequest = ownership ? ports.canRequest() : undefined;
      const window =
        ownership && canRequest
          ? playlistRequestWindow(entries, cursor, "playing", (id) =>
              entries.some((entry) => entry.segmentId === id && entry.file !== undefined),
            )
          : undefined;
      ports.capture?.record("queue-window", {
        ownership,
        canRequest,
        window: window !== undefined,
        entryCount: entries.length,
        rejectionReason: !ownership
          ? "owner"
          : !canRequest
            ? "access"
            : window === undefined
              ? "window"
              : "none",
      });
      return window;
    },
    {
      now: ports.now,
      schedule: ports.schedule,
      createController: () => new AbortController(),
      playbackChanged: () => new Error("Read aloud cancelled"),
      classifyFailure: readAloudFailure,
    },
  );
  const serialize = (operation: () => Promise<void> | void) => {
    mutation = mutation.then(operation).catch(fail);
    return mutation;
  };
  const drive = () => {
    if (!owns() || editing || clearInProgress) return;
    // Append only the continuous ready prefix, regardless of completion order.
    for (let index = attached.length; index < entries.length; index++) {
      const entry = entries[index]!;
      if (!owns() || editing) return;
      if (!entry.file || entry.abort.signal.aborted) break;
      attached.push(entry);
      ports.native.add(entry.file.uri);
      if (!owns()) return;
    }
    const current = entries[cursor];
    if (current?.file && attached.includes(current)) {
      if (selected !== current) {
        selected = current;
        ports.native.select(attached.indexOf(current));
        if (!owns() || selected !== current || entries[cursor] !== current) return;
        ports.native.continueRequested();
      }
    }
    if (!owns()) return;
    // A partially downloaded entry is already billable and remains available for replay.
    if (!ports.stream) queue.retainActive(current?.segmentId, entries[cursor + 1]?.segmentId);
    else queue.pump();
    publish();
  };
  const removeFile = (file: ReadAloudFile) => {
    file.remove();
    files.delete(file);
  };
  const unlisten = ports.native.listen((event) => {
    if (!owns()) return;
    if (event.kind === "intent") {
      if (held || clearInProgress) return;
      ports.capture?.record("native-intent", {
        requested: event.requested,
        revision: event.revision,
        current: event.revision >= revision,
      });
      if (event.revision < revision) return;
      requested = event.requested;
      publish();
      return;
    }
    if (editing || clearInProgress || event.revision < revision) return;
    if (event.failed) {
      fail(new ReadAloudFailure("audio"));
      return;
    }
    const nativeEntry = attached.find((entry) => entry.file?.uri === event.uri);
    if (!nativeEntry || nativeEntry.abort.signal.aborted) return;
    if (event.playing && !nativeEntry.playingReported) {
      nativeEntry.playingReported = true;
      ports.capture?.record("native-playing", { item: nativeEntry.bubbleId });
    }
    const index = entries.indexOf(nativeEntry);
    if (index < 0 || (nativeEntry.state === "done" && selected !== nativeEntry)) return;
    if (event.ended || nativeEntry !== selected) {
      ports.capture?.record("native-transition", {
        generation: ports.generation,
        revision,
        cursor: index,
        transition: event.ended ? "ended" : "auto",
      });
    }
    if (event.ended) {
      if (selected !== nativeEntry) return;
      nativeEntry.state = "done";
      selected = undefined;
      cursor = index + 1;
    } else {
      cursor = index;
      selected = nativeEntry;
      nativeEntry.state = "playing";
    }
    drive();
  });

  const playback = {
    accept(output: ReadAloudOutput) {
      if (output.generation !== ports.generation) {
        ports.capture?.record("playback-accepted", {
          matches: false,
          rejectionReason: "generation",
        });
        return;
      }
      if (output.kind === "cancel-generation") {
        void playback.dispose();
        return;
      }
      if (!owns()) return;
      if (output.kind === "cancel-item") {
        const cancelled = entries.filter((entry) => entry.bubbleId === output.itemId);
        for (const entry of cancelled) entry.abort.abort();
        if (cancelled.length === 0) return;
        void serialize(async () => {
          editing = true;
          try {
            for (let index = attached.length - 1; index >= 0; index--) {
              const entry = attached[index]!;
              if (!cancelled.includes(entry)) continue;
              await ports.native.remove(index);
              attached.splice(index, 1);
            }
            for (const entry of cancelled) {
              if (entry.file) removeFile(entry.file);
              const index = entries.indexOf(entry);
              if (index < cursor) cursor--;
              if (selected === entry) selected = undefined;
              if (index >= 0) entries.splice(index, 1);
            }
          } finally {
            editing = false;
          }
          drive();
        });
        return;
      }
      const segment = output.segment;
      if (entries.some((entry) => entry.segmentId === segment.id)) {
        ports.capture?.record("playback-accepted", {
          item: segment.itemId,
          rejectionReason: "duplicate",
        });
        return;
      }
      if (entries.length >= 1024) {
        fail(new ReadAloudFailure("cache"));
        return;
      }
      const entry: Entry = {
        segment,
        segmentId: segment.id,
        bubbleId: segment.itemId,
        orderKey: segment.order,
        state: "reserved",
        abort: new AbortController(),
      };
      if (insertPlaylistItem(entries, entry, cursor)) cursor++;
      ports.capture?.record("playback-accepted", {
        item: segment.itemId,
        matches: true,
        entryCount: entries.length,
        rejectionReason: "none",
      });
      void queue
        .request({
          cycle,
          segmentId: entry.segmentId,
          scope: JSON.stringify([ports.ref.environmentId, ports.provider]),
          signal: entry.abort.signal,
          onStatus(status) {
            if (!usable(entry)) return;
            rateLimited = status === "rate-limited";
            publish();
          },
          async run(attempt, onAudio) {
            ports.capture?.record("queue-run", { item: segment.itemId });
            const canSend = () => usable(entry, attempt.signal);
            try {
              if (!canSend()) return;
              const reserveBytes = (length: number) => {
                if (bytesWritten + length > 32 * 1024 * 1024) throw new ReadAloudFailure("cache");
                bytesWritten += length;
              };
              const admit = async (file: ReadAloudFile) => {
                if (!canSend()) {
                  removeFile(file);
                  return;
                }
                entry.file = file;
                entry.state = "ready";
                rateLimited = false;
                await serialize(drive);
              };
              if (ports.stream && ports.openStream) {
                let file: ReadAloudStreamFile | undefined;
                const open = ports.openStream;
                try {
                  await ports.stream(segment.text, attempt.signal, canSend, async (chunk) => {
                    if (!canSend()) throw new ReadAloudFailure("authorization");
                    reserveBytes(chunk.byteLength);
                    const first = file === undefined;
                    file ??= await open();
                    files.add(file);
                    if (!canSend()) throw new ReadAloudFailure("authorization");
                    await file.append(chunk);
                    if (first) {
                      ports.capture?.record("first-audio-byte", { item: segment.itemId });
                      onAudio();
                      await admit(file);
                    }
                  });
                  if (file && canSend()) await file.finish();
                } finally {
                  if (file && entry.file !== file) removeFile(file);
                }
                if (file && canSend())
                  ports.capture?.record("audio-stream-complete", { item: segment.itemId });
                return;
              }
              const bytes = await ports.synthesize(segment.text, attempt.signal, canSend);
              if (!canSend()) return;
              (ports.validateAudio ?? validateReadAloudMp3)(bytes);
              onAudio();
              if (!canSend()) return;
              reserveBytes(bytes.length);
              const file = await ports.write(bytes);
              files.add(file);
              await admit(file);
            } catch (error) {
              if (attempt.signal.aborted && usable(entry)) throw new ReadAloudFailure("timeout");
              throw error;
            }
          },
        })
        .catch((error: unknown) => {
          if (!usable(entry)) return;
          // The queue's attempt deadline is a failure, while session/item abort is cancellation.
          fail(error);
        });
      drive();
    },
    refresh: drive,
    setRequested(next: boolean) {
      if (!owns()) return;
      requested = next;
      ports.native.requestPlay(next && !held && !clearInProgress, ++revision);
      ports.capture?.record("app-intent", { requested: next, revision });
      publish();
    },
    setHeld(next: boolean) {
      if (!owns() || held === next) return;
      held = next;
      ports.native.requestPlay(requested && !held && !clearInProgress, ++revision);
    },
    clear() {
      if (!owns() || clearInProgress) return;
      clearInProgress = true;
      for (const entry of entries) entry.abort.abort();
      const removed = entries.splice(0);
      queue.cancelAll();
      cursor = 0;
      selected = undefined;
      ports.native.requestPlay(false, ++revision);
      publish();
      void serialize(async () => {
        for (let index = attached.length - 1; index >= 0; index--) {
          await ports.native.remove(index);
          attached.splice(index, 1);
        }
        for (const entry of removed) if (entry.file) removeFile(entry.file);
        clearInProgress = false;
        if (!owns()) return;
        ports.native.requestPlay(requested && !held, ++revision);
        drive();
      });
    },
    navigate(direction: -1 | 1) {
      if (!owns()) return;
      const target = entries[cursor + direction];
      if (!target?.file) return;
      cursor += direction;
      ports.capture?.record("navigation", {
        generation: ports.generation,
        revision,
        cursor,
        command: "app",
      });
      selected = undefined;
      target.state = "ready";
      drive();
    },
    dispose(): Promise<void> {
      if (disposed) return disposed;
      closed = true;
      for (const entry of entries) entry.abort.abort();
      queue.cancelAll();
      unlisten();
      // A recorder can activate before asynchronous source detachment finishes.
      try {
        ports.native.requestPlay(false, ++revision);
      } catch {}
      disposed = mutation
        .then(() => ports.native.detach())
        .then(() => {
          for (const file of files) removeFile(file);
          entries.length = 0;
          attached.length = 0;
        });
      return disposed;
    },
    get settled() {
      return mutation;
    },
  };
  ports.native.requestPlay(true, ++revision);
  publish();
  return playback;
}
