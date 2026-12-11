import type { TtsRequestQueue } from "./tts-request-queue"
import type { TtsRequestProgress } from "./tts-types"

export type PlaybackRequestProgress = TtsRequestProgress | "queued"

export type PlaybackRequestUpdate = Readonly<{
  segmentId: string
  sequence: number
  text?: string
  progress: PlaybackRequestProgress
  retryAt?: number
}>

type Listener = (update: PlaybackRequestUpdate) => void

let nextSequence = 0
const listeners = new WeakMap<TtsRequestQueue, Set<Listener>>()

export function observePlaybackRequests(queue: TtsRequestQueue, listener: Listener): () => void {
  let subscribers = listeners.get(queue)
  if (!subscribers) {
    subscribers = new Set()
    listeners.set(queue, subscribers)
  }
  const subscription = (update: PlaybackRequestUpdate) => listener(update)
  subscribers.add(subscription)
  return () => {
    subscribers.delete(subscription)
    if (subscribers.size === 0) listeners.delete(queue)
  }
}

export function observePlaybackRequest(
  queue: TtsRequestQueue,
  segmentId: string,
  text?: string,
): ((progress: PlaybackRequestProgress, retryAt?: number) => void) | undefined {
  const subscribers = listeners.get(queue)
  if (!subscribers) return undefined

  const sequence = ++nextSequence
  const active = [...subscribers]
  return (progress, retryAt) => {
    for (const listener of active) {
      if (!subscribers.has(listener)) continue
      try {
        listener({ segmentId, sequence, text, progress, retryAt })
      } catch {
        // Observers have no control over queue admission, audio or cancellation.
      }
    }
  }
}
