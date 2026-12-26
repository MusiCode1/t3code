import { segmentNavigation, evictReadAloudHead } from "@t3tools/client-runtime/read-aloud-queue";
import type { ScopedThreadRef } from "@t3tools/contracts";
import {
  PlaylistReplay,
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
  | { kind: "focus"; focus: string; revision: number }
  | {
      kind: "navigation";
      revision: number;
      direction: -1 | 1;
      operation: number;
      command: "key" | "controller" | "notification";
    }
  | { kind: "intent"; requested: boolean; revision: number }
  | {
      kind: "state";
      revision: number;
      uri: string | null;
      ended: boolean;
      failed: boolean;
      playing?: boolean;
      automatic?: boolean;
      selection?: number;
    };
export type ReadAloudNative = {
  navigation?(previous: boolean, next: boolean, active: boolean): void;
  add(uri: string): void;
  arm(requested: boolean, revision: number): void;
  select(index: number, selection: number): void;
  remove(index: number): Promise<void>;
  requestPlay(requested: boolean, revision: number): void;
  continueRequested(): void;
  listen(listener: (event: ReadAloudNativeEvent) => void): () => void;
  detach(): Promise<void>;
};
export type ReadAloudFile = {
  readonly uri: string;
  exists?(): boolean;
  remove(): void | Promise<void>;
};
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
  complete?: boolean;
  bytes: number;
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
  const replay = new PlaylistReplay();
  let cursor = 0;
  let requested = true;
  let held = false;
  let clearInProgress = false;
  let revision = 0;
  let operation = 0;
  let bytesWritten = 0;
  let rateLimited = false;
  let closed = false;
  let mutation = Promise.resolve();
  let disposed: Promise<void> | undefined;
  let audible = false;
  let selected: Entry | undefined;
  let editing = false;
  let lastState = "";
  const owns = () => !closed && ports.owns();
  const usable = (entry: Entry, signal?: AbortSignal) =>
    owns() && !entry.abort.signal.aborted && !signal?.aborted;
  const navigation = () =>
    segmentNavigation(cursor, entries.length, attached.length, held || clearInProgress);
  const publish = () => {
    if (!owns()) return;
    const current = entries[cursor];
    const currentText = selected?.file ? selected.segment.text : undefined;
    const state: ReadAloudPlaybackState = {
      ...(currentText === undefined ? {} : { currentText }),
      ...(current === undefined ? {} : { index: cursor, count: entries.length }),
      requested,
      ...navigation(),
      waiting: current !== undefined && (!current.file || (requested && !audible)),
      rateLimited,
    };
    const key = JSON.stringify([state, held, clearInProgress]);
    if (key !== lastState) {
      lastState = key;
      ports.native.navigation?.(state.previous, state.next, !held && !clearInProgress);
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
        ownership && canRequest && requested && !held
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
    const task = mutation.then(operation);
    mutation = task.catch(fail);
    return task;
  };
  const removeFile = async (file: ReadAloudFile) => {
    try {
      await file.remove();
    } catch {
      throw new ReadAloudFailure("cache");
    }
    files.delete(file);
  };
  const release = async (entry: Entry) => {
    if (entry.file && files.has(entry.file)) await removeFile(entry.file);
    bytesWritten -= entry.bytes;
    entry.bytes = 0;
  };
  const trim = async (extra = 0) => {
    while (evictReadAloudHead(cursor, bytesWritten + extra, entries.length)) {
      const first = entries[0];
      if (!first?.complete || first === selected || first !== attached[0]) break;
      editing = true;
      try {
        await ports.native.remove(0);
        attached.shift();
        if (entries[0] === first) {
          entries.shift();
          cursor--;
        }
        await release(first);
      } finally {
        editing = false;
      }
    }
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
        audible = false;
        ports.native.select(attached.indexOf(current), replay.revision);
        if (!owns() || selected !== current || entries[cursor] !== current) return;
        if (!held) ports.native.continueRequested();
      }
    }
    if (!owns()) return;
    // A partially downloaded entry is already billable and remains available for replay.
    queue.pump();
    publish();
  };

  const unlisten = ports.native.listen((event) => {
    if (!owns()) return;
    if (event.kind === "focus") {
      ports.capture?.record("audio-focus", {
        generation: ports.generation,
        revision: event.revision,
        focus: event.focus,
      });
      return;
    }
    if (event.kind === "navigation") {
      if (event.operation <= operation || event.revision !== revision) return;
      operation = event.operation;
      playback.navigate(event.direction, event.command);
      return;
    }
    if (event.kind === "intent") {
      if (held || clearInProgress) return;
      ports.capture?.record("native-intent", {
        requested: event.requested,
        revision: event.revision,
        current: event.revision >= revision,
      });
      if (event.revision < revision) return;
      requested = event.requested;
      if (!requested) audible = false;
      drive();
      return;
    }
    if (
      editing ||
      held ||
      clearInProgress ||
      event.revision < revision ||
      (event.selection !== undefined && event.selection !== replay.revision)
    )
      return;
    if (event.failed) {
      fail(new ReadAloudFailure("audio"));
      return;
    }
    const nativeEntry = attached.find((entry) => entry.file?.uri === event.uri);
    if (!nativeEntry || nativeEntry.abort.signal.aborted) return;
    const index = entries.indexOf(nativeEntry);
    if (index < 0 || !selected) return;
    if (nativeEntry !== selected) {
      if (!event.automatic || index !== cursor + 1) return;
      selected.state = "done";
      if (nativeEntry.state === "done" && !replay.shouldReplay(nativeEntry)) return;
      selected = nativeEntry;
      cursor = index;
    }
    audible = event.playing === true;
    if (event.playing && !nativeEntry.playingReported) {
      nativeEntry.playingReported = true;
      ports.capture?.record("native-playing", { item: nativeEntry.bubbleId });
    }

    if (event.ended || event.automatic) {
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
    if (cursor > 64)
      void serialize(async () => {
        await trim();
        drive();
      });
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
        if (selected && cancelled.includes(selected)) {
          selected = undefined;
          replay.navigate(undefined, undefined);
          ports.native.requestPlay(false, ++revision);
          ports.native.arm(requested && !held, ++revision);
        }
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
              await release(entry);
              const index = entries.indexOf(entry);
              if (index >= 0 && index < cursor) cursor--;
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
      if (entries.length >= 1024 && (entries.length - cursor >= 1024 || !entries[0]?.complete)) {
        fail(new ReadAloudFailure("cache"));
        return;
      }
      const entry: Entry = {
        segment,
        segmentId: segment.id,
        bubbleId: segment.itemId,
        orderKey: segment.order,
        state: "reserved",
        bytes: 0,
        abort: new AbortController(),
      };
      if (insertPlaylistItem(entries, entry, cursor)) cursor++;
      ports.capture?.record("playback-accepted", {
        item: segment.itemId,
        matches: true,
        entryCount: entries.length,
        rejectionReason: "none",
      });
      if (entries.length > 1024)
        void serialize(async () => {
          await trim();
          drive();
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
              const reserveBytes = async (length: number) => {
                if (entry.bytes + length > 16 * 1024 * 1024) throw new ReadAloudFailure("cache");
                if (bytesWritten + length > 32 * 1024 * 1024) await trim(length);
                if (!canSend()) return;
                if (bytesWritten + length > 32 * 1024 * 1024) throw new ReadAloudFailure("cache");
                entry.bytes += length;
                bytesWritten += length;
              };
              const admit = async (file: ReadAloudFile) => {
                if (!canSend()) {
                  await removeFile(file);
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
                    await serialize(() => reserveBytes(chunk.byteLength));
                    if (!canSend() || closed) return;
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
                  if (file && canSend()) {
                    await file.finish();
                    entry.complete = true;
                  }
                } finally {
                  if (file && entry.file !== file) await removeFile(file);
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
              await serialize(() => reserveBytes(bytes.length));
              if (!canSend()) return;
              entry.complete = true;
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
    get idle() {
      return requested && !held && !clearInProgress && !entries[cursor];
    },
    refresh: drive,
    setRequested(next: boolean) {
      if (!owns()) return;
      requested = next;
      if (!next) audible = false;
      if (selected && !held && !clearInProgress) ports.native.requestPlay(next, ++revision);
      else ports.native.arm(next && !held, ++revision);
      ports.capture?.record("app-intent", { requested: next, revision });
      drive();
    },
    setHeld(next: boolean) {
      if (!owns() || held === next) return;
      held = next;
      if (held) audible = false;
      if (selected && !clearInProgress) ports.native.requestPlay(requested && !held, ++revision);
      else ports.native.arm(requested && !held, ++revision);
      drive();
    },
    clear(keepHistory = false) {
      if (!owns() || clearInProgress) return;
      clearInProgress = true;
      const keep = keepHistory
        ? entries.filter(
            (entry) =>
              !entry.abort.signal.aborted &&
              entry.complete &&
              (entry.state === "done" || entry.playingReported),
          )
        : [];
      for (const entry of keep) entry.state = "done";
      const removed = entries.filter((entry) => !keep.includes(entry));
      for (const entry of removed) entry.abort.abort();
      entries.splice(0, entries.length, ...keep);
      replay.navigate(undefined, undefined);
      queue.cancelAll();
      cursor = keep.length;
      selected = undefined;
      ports.native.requestPlay(false, ++revision);
      publish();
      void serialize(async () => {
        for (let index = attached.length - 1; index >= 0; index--) {
          if (!removed.includes(attached[index]!)) continue;
          await ports.native.remove(index);
          attached.splice(index, 1);
        }
        for (const entry of removed) await release(entry);
        clearInProgress = false;
        if (!owns()) return;
        ports.native.arm(requested && !held, ++revision);
        drive();
      });
    },
    navigate(direction: -1 | 1, command = "app") {
      if (!owns() || editing) return;
      const target = entries[cursor + direction];
      if (!target || !navigation()[direction === -1 ? "previous" : "next"]) return;
      if (target.file?.exists?.() === false) {
        playback.accept({
          kind: "cancel-item",
          generation: ports.generation,
          itemId: target.bubbleId,
        });
        return;
      }
      replay.navigate(
        target.segmentId,
        direction < 0 ? (entries[cursor] ?? entries.at(-1))?.orderKey : undefined,
      );
      replay.shouldReplay(target);
      if (!target.file) ports.native.arm(requested, ++revision);
      cursor += direction;
      ports.capture?.record("navigation", {
        generation: ports.generation,
        revision,
        cursor,
        command,
        sequence: operation,
      });
      selected = undefined;
      if (target.file) target.state = "ready";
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
        .then(async () => {
          for (const file of files) await removeFile(file);
          entries.length = 0;
          attached.length = 0;
        });
      return disposed;
    },
    get settled() {
      return mutation;
    },
  };
  ports.native.arm(true, ++revision);
  publish();
  return playback;
}
