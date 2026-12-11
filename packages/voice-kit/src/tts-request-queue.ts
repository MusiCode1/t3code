import {
  ATTEMPT_TIMEOUT_MS,
  eligibleRequests,
  holdBlocks,
  holdNeedsClock,
  holdWakeAt,
  MAX_ACTIVE_REQUESTS,
  matchesHold,
  nextRequestHold,
  type RequestHold,
  retryDelay,
  wakeDelay,
} from "./playback-request-policy"
import type { TtsRequestFailure } from "./tts-request-failure"

export type SchedulePlaybackTask = (callback: () => void, delayMs: number) => () => void

export type TtsRequestPorts = {
  now(): number
  schedule: SchedulePlaybackTask
  createController(): AbortController
  playbackChanged(): unknown
  classifyFailure(error: unknown): TtsRequestFailure
}

type QueueProgress = "queued" | "rate-limited" | "quota-exhausted" | "authorization"

export type TtsPlaybackCycle = { readonly kind: "automatic" | "explicit" }

type Request = {
  cycle: TtsPlaybackCycle
  segmentId: string
  scope: string
  signal: AbortSignal
  run(attempt: AbortController, onAudio: () => void): Promise<void>
  onStatus?(progress: QueueProgress, until?: number): void
}

type Job = Request & {
  done: Promise<void>
  resolve(): void
  reject(error: unknown): void
  onAbort(): void
  attempt?: AbortController
  firstAudio: boolean
}

type Hold = RequestHold<Job>

export type PlaybackRequestWindow = {
  current?: string
  next?: string
  currentReady: boolean
  admit?(segmentId: string): void
}

export class TtsRequestQueue {
  readonly #jobs = new Map<string, Job>()
  readonly #active = new Set<Job>()
  readonly #holds = new Map<string, Hold>()
  readonly #failedCycles = new WeakMap<TtsPlaybackCycle, Map<string, Hold>>()
  #cancelWake?: () => void

  constructor(
    private readonly playbackWindow: () => PlaybackRequestWindow | undefined,
    private readonly ports: TtsRequestPorts,
  ) {}

  get inFlight(): number {
    return this.#active.size
  }

  get capacity(): number {
    return MAX_ACTIVE_REQUESTS
  }

  request(request: Request): Promise<void> {
    if (request.signal.aborted) return Promise.reject(request.signal.reason)
    const previous = this.#jobs.get(request.segmentId)
    if (previous) return previous.done

    const hold = this.#holds.get(request.scope)
    const blocked = this.#blockedHold(request, hold)
    if (blocked) {
      this.#reportHold(request, blocked)
      return Promise.reject(blocked.error)
    }

    let resolve!: () => void
    let reject!: (error: unknown) => void
    const promise = new Promise<void>((complete, fail) => {
      resolve = complete
      reject = fail
    })
    const job: Job = {
      ...request,
      done: promise,
      resolve,
      reject,
      firstAudio: false,
      onAbort: () => this.cancel(request.segmentId, request.signal.reason),
    }
    this.#jobs.set(job.segmentId, job)
    job.signal.addEventListener("abort", job.onAbort, { once: true })
    if (hold && !hold.closed) this.#reportHold(job, hold)
    else job.onStatus?.("queued")
    this.pump()
    return promise
  }

  cancel(segmentId: string, reason: unknown = this.ports.playbackChanged()): void {
    const job = this.#jobs.get(segmentId)
    if (!job) return
    this.#settle(job, reason, true)
    job.attempt?.abort(reason)
  }

  retainActive(current?: string, next?: string): void {
    for (const job of this.#active) {
      if (
        job.segmentId !== current &&
        job.segmentId !== next &&
        this.#jobs.get(job.segmentId) === job
      ) {
        this.cancel(job.segmentId)
      }
    }
    this.pump()
  }

  cancelAll(): void {
    this.#cancelWake?.()
    this.#cancelWake = undefined
    for (const id of this.#jobs.keys()) this.cancel(id)
  }

  pump(): void {
    this.#cancelWake?.()
    this.#cancelWake = undefined
    const requestWindow = this.playbackWindow()
    if (!requestWindow?.current || this.#active.size >= MAX_ACTIVE_REQUESTS) return

    const current = this.#jobs.get(requestWindow.current)
    const eligible = eligibleRequests(
      requestWindow.current,
      requestWindow.next,
      requestWindow.currentReady,
      current?.firstAudio,
    )
    let wakeAt = Infinity
    for (const id of eligible) {
      if (!id || this.#active.size >= MAX_ACTIVE_REQUESTS) continue
      requestWindow.admit?.(id)
      const job = this.#jobs.get(id)
      if (!job || job.attempt) continue
      const hold = this.#holds.get(job.scope)
      const blocked = this.#blockedHold(job, hold)
      if (blocked) {
        this.#reportHold(job, blocked)
        this.#settle(job, blocked.error, true)
        continue
      }
      const holdUntil = hold && !hold.closed ? holdWakeAt(hold, this.ports.now()) : undefined
      if (holdUntil !== undefined) {
        wakeAt = Math.min(wakeAt, holdUntil)
        continue
      }
      if (hold?.probe) continue
      if (hold) hold.probe = job
      void this.#start(job)
    }
    if (Number.isFinite(wakeAt)) {
      this.#cancelWake = this.ports.schedule(() => this.pump(), wakeDelay(wakeAt, this.ports.now()))
    }
  }

  async #start(job: Job): Promise<void> {
    const attempt = this.ports.createController()
    job.attempt = attempt
    job.firstAudio = false
    this.#active.add(job)
    const cancelTimeout = this.ports.schedule(
      () => attempt.abort(new Error("TTS response timed out")),
      ATTEMPT_TIMEOUT_MS,
    )
    try {
      await job.run(attempt, () => {
        if (job.firstAudio || attempt.signal.aborted) return
        job.firstAudio = true
        this.pump()
      })
      attempt.signal.throwIfAborted()
      if (this.#holds.get(job.scope)?.probe === job) {
        this.#holds.delete(job.scope)
      }
      this.#settle(job)
    } catch (error) {
      if (this.#jobs.get(job.segmentId) === job) this.#handleFailure(job, error)
    } finally {
      cancelTimeout()
      this.#active.delete(job)
      job.attempt = undefined
      const hold = this.#holds.get(job.scope)
      if (hold?.probe === job) hold.probe = undefined
      this.pump()
    }
  }

  #handleFailure(job: Job, error: unknown): void {
    const failure = this.ports.classifyFailure(error)
    const hold = this.#holds.get(job.scope)
    const blocked = this.#blockedHold(job, hold)
    if (blocked && hold?.probe !== job) {
      this.#reportHold(job, blocked)
      this.#settle(job, blocked.error, true)
      return
    }
    if (failure.reason === "failed") {
      this.#settle(job, failure, true)
      if (hold?.probe === job) this.#holdScope(job, { ...hold, probe: undefined, closed: true })
      return
    }

    const delay = retryDelay(failure)
    const retryAt = delay === undefined ? undefined : this.ports.now() + delay
    this.#holdScope(job, nextRequestHold(failure, hold, job, job.firstAudio, retryAt))
  }

  #holdScope(job: Job, hold: Hold): void {
    this.#holds.set(job.scope, hold)
    if (hold.closed) {
      const scopes = this.#failedCycles.get(job.cycle) ?? new Map<string, Hold>()
      scopes.set(job.scope, hold)
      this.#failedCycles.set(job.cycle, scopes)
    }
    for (const pending of this.#jobs.values()) {
      if (!matchesHold(pending, job, hold.closed)) continue
      this.#reportHold(pending, hold)
      if (hold.closed) this.#settle(pending, hold.error, true)
    }
  }

  #blockedHold(request: Request, hold: Hold | undefined): Hold | undefined {
    const failed = this.#failedCycles.get(request.cycle)?.get(request.scope)
    if (failed) return failed
    const explicit = request.cycle.kind === "explicit"
    const now = holdNeedsClock(hold, explicit) ? this.ports.now() : undefined
    return hold && holdBlocks(hold, explicit, now) ? hold : undefined
  }

  #reportHold(request: Request, hold: Hold): void {
    const reason = hold.error.reason
    if (reason !== "failed") {
      request.onStatus?.(reason, hold.until || undefined)
    }
  }

  #settle(job: Job, error?: unknown, failed = false): void {
    if (this.#jobs.get(job.segmentId) !== job) return
    this.#jobs.delete(job.segmentId)
    job.signal.removeEventListener("abort", job.onAbort)
    if (failed) job.reject(error)
    else job.resolve()
  }
}
