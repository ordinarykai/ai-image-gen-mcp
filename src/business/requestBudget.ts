import { IMAGE_REQUEST_TIMEOUT_MS } from '../types/image.js'
import { PublicImageError } from '../utils/errors.js'

const REQUEST_BUDGET_DEFAULTS = {
  maxActive: 2,
  maxActiveBytes: 32 * 1024 * 1024,
  maxRequestBytes: 32 * 1024 * 1024,
  maxWaiting: 16,
  maxInFlight: 18,
  timeoutMs: IMAGE_REQUEST_TIMEOUT_MS,
} as const

export interface RequestBudgetOptions {
  readonly maxActive: number
  readonly maxActiveBytes: number
  readonly maxRequestBytes: number
  readonly maxWaiting: number
  readonly maxInFlight: number
  readonly timeoutMs?: number
}

export interface RequestLease {
  readonly signal: AbortSignal
  release(): Promise<void>
}

interface QueuedRequest {
  readonly byteLength: number
  readonly controller: AbortController
  readonly grant: (lease: RequestLease) => void
  readonly reject: (error: Error) => void
  readonly removeAbort: () => void
  readonly timer: ReturnType<typeof setTimeout>
  granted: boolean
  released: boolean
}

export interface RequestBudgetSnapshot {
  readonly active: number
  readonly activeBytes: number
  readonly waiting: number
  readonly inFlight: number
}

/** Fair FIFO admission for image work and its aggregate reference-buffer budget. */
export class RequestBudget {
  private active = 0
  private activeBytes = 0
  private readonly queue: QueuedRequest[] = []

  constructor(private readonly options: RequestBudgetOptions = REQUEST_BUDGET_DEFAULTS) {
    const values = [
      options.maxActive,
      options.maxActiveBytes,
      options.maxRequestBytes,
      options.maxWaiting,
      options.maxInFlight,
      options.timeoutMs ?? REQUEST_BUDGET_DEFAULTS.timeoutMs,
    ]
    if (
      values.some((value) => !Number.isSafeInteger(value) || value < 0) ||
      options.maxActive < 1 ||
      options.maxRequestBytes < 1 ||
      options.maxInFlight < options.maxActive
    ) {
      throw new RangeError('Request budget limits must be nonnegative safe integers.')
    }
  }

  snapshot(): RequestBudgetSnapshot {
    return {
      active: this.active,
      activeBytes: this.activeBytes,
      waiting: this.queue.filter((request) => !request.released).length,
      inFlight: this.active + this.queue.filter((request) => !request.released).length,
    }
  }

  acquire(
    byteLength: number,
    options: { readonly signal?: AbortSignal; readonly timeoutMs?: number } = {}
  ): Promise<RequestLease> {
    if (
      !Number.isSafeInteger(byteLength) ||
      byteLength < 0 ||
      byteLength > this.options.maxRequestBytes ||
      byteLength > this.options.maxActiveBytes
    ) {
      return Promise.reject(
        new PublicImageError(
          'INPUT_LIMIT',
          'Image references exceed the local resource budget.',
          'Reduce the image count or compress the reference images.'
        )
      )
    }
    const { signal } = options
    if (signal?.aborted) {
      return Promise.reject(signal.reason)
    }
    const maxActive = Math.min(
      this.options.maxActive,
      Math.floor(this.options.maxActiveBytes / Math.max(byteLength, 1))
    )
    const canStartNow =
      this.queue.length === 0 &&
      this.active < maxActive &&
      this.activeBytes + byteLength <= this.options.maxActiveBytes
    if (
      !canStartNow &&
      (this.queue.length >= this.options.maxWaiting ||
        this.active + this.queue.length >= this.options.maxInFlight)
    ) {
      return Promise.reject(
        new PublicImageError(
          'BUSY',
          'The image service is busy.',
          'Wait briefly and submit the request again.'
        )
      )
    }
    const timeoutMs = Math.min(
      options.timeoutMs ?? this.options.timeoutMs ?? REQUEST_BUDGET_DEFAULTS.timeoutMs,
      REQUEST_BUDGET_DEFAULTS.timeoutMs
    )
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
      return Promise.reject(
        new RangeError('Request deadlines must be between 1 and 300000 milliseconds.')
      )
    }

    return new Promise<RequestLease>((resolve, reject) => {
      const controller = new AbortController()
      let request: QueuedRequest
      const onAbort = (): void => {
        if (!request.granted) {
          this.remove(request)
          reject(signal?.reason)
          this.pump()
        } else if (!controller.signal.aborted) {
          controller.abort(signal?.reason)
        }
      }
      const removeAbort = (): void => signal?.removeEventListener('abort', onAbort)
      const timer = setTimeout(() => {
        const timeout = new PublicImageError(
          'TIMEOUT',
          'Image processing exceeded the request deadline.',
          'Retry with fewer or smaller reference images.'
        )
        if (!request.granted) {
          this.remove(request)
          reject(timeout)
          request.released = true
          removeAbort()
          this.pump()
        } else {
          controller.abort(timeout)
        }
      }, timeoutMs)
      timer.unref?.()
      request = {
        byteLength,
        controller,
        grant: resolve,
        reject,
        removeAbort,
        timer,
        granted: false,
        released: false,
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.queue.push(request)
      this.pump()
    })
  }

  private grant(
    byteLength: number,
    controller: AbortController,
    removeAbort: () => void,
    request: QueuedRequest | undefined
  ): RequestLease {
    this.active += 1
    this.activeBytes += byteLength
    let released = false
    return {
      signal: controller.signal,
      release: async (): Promise<void> => {
        if (released) {
          return
        }
        released = true
        if (request) {
          clearTimeout(request.timer)
          request.removeAbort()
          request.released = true
        } else {
          removeAbort()
        }
        this.active -= 1
        this.activeBytes -= byteLength
        this.pump()
      },
    }
  }

  private remove(request: QueuedRequest): void {
    const index = this.queue.indexOf(request)
    if (index >= 0) {
      this.queue.splice(index, 1)
    }
    clearTimeout(request.timer)
    request.removeAbort()
    request.released = true
  }

  private pump(): void {
    while (this.queue.length > 0) {
      const request = this.queue[0]
      if (!request || request.released) {
        this.queue.shift()
        continue
      }
      const possibleActive = Math.min(
        this.options.maxActive,
        Math.floor(this.options.maxActiveBytes / Math.max(request.byteLength, 1))
      )
      if (
        this.active >= possibleActive ||
        this.activeBytes + request.byteLength > this.options.maxActiveBytes
      ) {
        return
      }
      this.queue.shift()
      request.granted = true
      request.grant(
        this.grant(request.byteLength, request.controller, request.removeAbort, request)
      )
    }
  }
}
