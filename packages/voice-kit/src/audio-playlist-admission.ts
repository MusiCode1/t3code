import type { AudioPlaylistTransport, PlaylistItem } from "./audio-playlist-types"
import { observePlaybackRequest } from "./playback-request-observation"
import {
  decideReplay,
  isPreparedItem,
  playlistInsertion,
  playlistWindow,
  replayThrough,
  shouldInvalidateItem,
} from "./playback-request-policy"
import type { OrderKey } from "./tts-queue"
import type {
  PlaybackRequestWindow,
  SchedulePlaybackTask,
  TtsRequestQueue,
} from "./tts-request-queue"

export function insertPlaylistItem(
  items: PlaylistItem[],
  item: PlaylistItem,
  cursor: number,
): boolean {
  const { index, advanceCursor } = playlistInsertion(items, item, cursor)
  items.splice(index, 0, item)
  return advanceCursor
}

export function playlistRequestWindow(
  items: readonly PlaylistItem[],
  cursor: number,
  transport: AudioPlaylistTransport,
  isComplete: (segmentId: string) => boolean,
): PlaybackRequestWindow | undefined {
  const requestWindow = playlistWindow(items, cursor, transport)
  if (!requestWindow) return undefined
  const { head, next } = requestWindow
  return {
    current: head.segmentId,
    next: next?.segmentId,
    currentReady: isComplete(head.segmentId),
    admit(id) {
      const item = id === head.segmentId ? head : next
      item?.owner?.preparePending?.(id)
    },
  }
}

export function announcePlaylistReservation(
  queue: TtsRequestQueue,
  items: readonly PlaylistItem[],
  cursor: number,
  segmentId: string,
  text?: string,
): void {
  // Publish only after insertion so observers can match the live playlist entry.
  observePlaybackRequest(queue, segmentId, text)?.("queued")
  queue.retainActive(items[cursor]?.segmentId, items[cursor + 1]?.segmentId)
}

export function waitForPlaylistItem(
  resolvers: Map<string, () => void>,
  segmentId: string,
  schedule: SchedulePlaybackTask,
  timeoutMs?: number,
): Promise<boolean> {
  let resolve!: (ready: boolean) => void
  const promise = new Promise<boolean>((complete) => {
    resolve = complete
  })
  const finish = (ready: boolean) => {
    resolvers.delete(segmentId)
    cancelTimeout?.()
    resolve(ready)
  }
  const cancelTimeout =
    timeoutMs === undefined ? undefined : schedule(() => finish(false), timeoutMs)
  resolvers.set(segmentId, () => finish(true))
  return promise
}

export function invalidateIncompleteItem(
  item: PlaylistItem,
  cancel: (segmentId: string) => void,
  invalidate: (item: PlaylistItem) => void,
  cancelUnprepared: boolean,
): void {
  const prepared = isPreparedItem(item.state)
  if (cancelUnprepared || prepared) {
    try {
      cancel(item.segmentId)
    } catch {
      // The audio sink may have already cancelled the segment.
    }
  }
  if (shouldInvalidateItem(prepared, item.state)) {
    item.state = "reserved"
    item.needsRefetch = true
    invalidate(item)
  }
}

/** Explicit navigation can replay its target and, when rewinding, already played audio through its origin. */
export class PlaylistReplay {
  revision = 0
  #target?: string
  #through?: OrderKey

  navigate(target: string | undefined, rewindFrom: OrderKey | undefined): void {
    this.revision++
    this.#target = target
    this.#through = replayThrough(this.#through, rewindFrom)
  }

  shouldReplay(item: PlaylistItem): boolean {
    const { through, replay } = decideReplay(item, this.#target, this.#through)
    this.#through = through
    this.#target = undefined
    return replay
  }

  clear(): void {
    this.#target = undefined
    this.#through = undefined
  }
}
