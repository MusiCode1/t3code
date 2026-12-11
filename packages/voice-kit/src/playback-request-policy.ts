import type {
  AudioPlaylistTransport,
  PlaylistItem,
  PlaylistItemState,
} from "./audio-playlist-types"
import { compareOrderKey, type OrderKey } from "./tts-queue"
import type { TtsRequestFailure } from "./tts-request-failure"

export const MAX_ACTIVE_REQUESTS = 2
export const ATTEMPT_TIMEOUT_MS = 60_000
const DEFAULT_COOLDOWN_MS = 10_000
// Keep the wake-up delay within the platform's signed 32-bit timer range.
const MAX_TIMER_MS = 2_147_483_647

export type RequestHold<Probe> = {
  error: TtsRequestFailure
  until: number
  probe?: Probe
  closed: boolean
  explicitOnly: boolean
}

export function eligibleRequests(
  current: string,
  next: string | undefined,
  currentReady: boolean,
  firstAudio: boolean | undefined,
): readonly (string | undefined)[] {
  return currentReady || firstAudio ? [current, next] : [current]
}

export function holdNeedsClock<Probe>(hold: RequestHold<Probe> | undefined, explicit: boolean) {
  return hold?.closed === true && (!hold.explicitOnly || explicit)
}

export function holdBlocks<Probe>(hold: RequestHold<Probe>, explicit: boolean, now?: number) {
  return (
    hold.closed && ((hold.explicitOnly && !explicit) || (now !== undefined && hold.until > now))
  )
}

export function holdWakeAt<Probe>(hold: RequestHold<Probe>, now: number): number | undefined {
  return hold.until > now ? hold.until : undefined
}

export function wakeDelay(wakeAt: number, now: number): number {
  return Math.min(MAX_TIMER_MS, Math.max(1, wakeAt - now))
}

export function retryDelay(failure: TtsRequestFailure): number | undefined {
  return (
    failure.retryAfterMs ?? (failure.reason === "rate-limited" ? DEFAULT_COOLDOWN_MS : undefined)
  )
}

export function nextRequestHold<Probe>(
  failure: TtsRequestFailure,
  prior: RequestHold<Probe> | undefined,
  job: Probe,
  firstAudio: boolean,
  retryAt: number | undefined,
): RequestHold<Probe> {
  const rateLimit = failure.reason === "rate-limited"
  const closed = !rateLimit || firstAudio || prior?.probe === job || prior?.closed === true
  return {
    error: failure,
    until: Math.max(retryAt ?? 0, prior?.until ?? 0),
    // A late 429 from another request must leave a recovery probe in control.
    probe: closed ? undefined : prior?.probe,
    closed,
    explicitOnly: retryAt === undefined || (rateLimit && prior?.explicitOnly === true),
  }
}

export function matchesHold(
  pending: { scope: string; attempt?: unknown; cycle: object },
  job: { scope: string; cycle: object },
  closed: boolean,
): boolean {
  return (
    pending.scope === job.scope &&
    (!pending.attempt || pending === job) &&
    (!closed || pending.cycle === job.cycle)
  )
}

export function playlistInsertion(
  items: readonly PlaylistItem[],
  item: PlaylistItem,
  cursor: number,
) {
  let index = items.length
  while (index > 0) {
    const previous = items[index - 1]
    if (!previous || compareOrderKey(item.orderKey, previous.orderKey) >= 0) break
    index--
  }
  // At idle-park, an insertion at the cursor is the next new item.
  return { index, advanceCursor: index < cursor || (index === cursor && cursor < items.length) }
}

export function playlistWindow(
  items: readonly PlaylistItem[],
  cursor: number,
  transport: AudioPlaylistTransport,
) {
  const head = items[cursor]
  return transport === "playing" && head ? { head, next: items[cursor + 1] } : undefined
}

export function isPreparedItem(state: PlaylistItemState): boolean {
  return state === "ready" || state === "playing"
}

export function shouldInvalidateItem(prepared: boolean, state: PlaylistItemState): boolean {
  return prepared || state === "reserved" || state === "loading"
}

export function replayThrough(through: OrderKey | undefined, rewindFrom: OrderKey | undefined) {
  return rewindFrom && (!through || compareOrderKey(rewindFrom, through) > 0) ? rewindFrom : through
}

export function decideReplay(item: PlaylistItem, target?: string, through?: OrderKey) {
  const remaining = through && compareOrderKey(item.orderKey, through) > 0 ? undefined : through
  const targeted = item.segmentId === target
  return {
    through: remaining,
    replay:
      (item.state === "done" && (targeted || remaining !== undefined)) ||
      (item.state === "skipped" && targeted),
  }
}
