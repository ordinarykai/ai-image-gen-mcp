import { channel } from 'node:diagnostics_channel'
import { IMAGE_REQUEST_TIMEOUT_MS, MAX_TOTAL_REFERENCE_BYTES } from '../types/image.js'
import { PublicImageError } from '../utils/errors.js'

const admission = channel('ai-image-gen-mcp:admission')

const DEFAULTS = {
  maxActive: 2,
  maxActiveBytes: MAX_TOTAL_REFERENCE_BYTES,
  maxRequestBytes: MAX_TOTAL_REFERENCE_BYTES,
  maxWaiting: 16,
  maxInFlight: 18,
  timeoutMs: IMAGE_REQUEST_TIMEOUT_MS,
} as const

interface BudgetOptions {
  readonly maxActive: number
  readonly maxActiveBytes: number
  readonly maxRequestBytes: number
  readonly maxWaiting: number
  readonly maxInFlight: number
  readonly timeoutMs?: number
}

interface DeadlineOptions {
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
}

export interface RequestLease {
  readonly signal: AbortSignal
  readonly startedAt: number
  checkActive(): void
  release(): void
}

interface RequestReservation extends RequestLease {
  admit(byteLength: number): Promise<RequestLease>
}

interface WaitingRequest {
  readonly byteLength: number
  grant(): void
  reject(reason: unknown): void
}

interface BudgetSnapshot {
  readonly active: number
  readonly activeBytes: number
  readonly waiting: number
  readonly inFlight: number
}

function busy(): PublicImageError {
  return new PublicImageError(
    'BUSY',
    'The image service is busy.',
    'Wait briefly and submit the request again.'
  )
}

/** Reserve before file metadata checks and admit before allocating reference buffers. */
export class RequestBudget {
  private active = 0
  private activeBytes = 0
  private inFlight = 0
  private readonly queue: WaitingRequest[] = []

  constructor(private readonly options: BudgetOptions = DEFAULTS) {
    const limits = [
      options.maxActive,
      options.maxActiveBytes,
      options.maxRequestBytes,
      options.maxWaiting,
      options.maxInFlight,
      options.timeoutMs ?? DEFAULTS.timeoutMs,
    ]
    if (
      limits.some((value) => !Number.isSafeInteger(value) || value < 0) ||
      options.maxActive < 1 ||
      options.maxInFlight < options.maxActive
    ) {
      throw new RangeError('Invalid image request budget limits.')
    }
  }

  snapshot(): BudgetSnapshot {
    return {
      active: this.active,
      activeBytes: this.activeBytes,
      waiting: this.queue.length,
      inFlight: this.inFlight,
    }
  }

  reserve(options: DeadlineOptions = {}): RequestReservation {
    const startedAt = performance.now()
    options.signal?.throwIfAborted()
    if (this.inFlight >= this.options.maxInFlight) {
      throw busy()
    }
    const timeoutMs = Math.min(
      options.timeoutMs ?? this.options.timeoutMs ?? DEFAULTS.timeoutMs,
      DEFAULTS.timeoutMs
    )
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
      throw new RangeError('Invalid image request deadline.')
    }

    this.inFlight += 1
    const controller = new AbortController()
    const forwardAbort = (): void => controller.abort(options.signal?.reason)
    options.signal?.addEventListener('abort', forwardAbort, { once: true })
    const deadline = startedAt + timeoutMs
    const expire = (): void => {
      controller.abort(
        new PublicImageError(
          'TIMEOUT',
          'Image processing exceeded the request deadline.',
          'Retry with fewer or smaller reference images.'
        )
      )
    }
    const checkActive = (): void => {
      if (!controller.signal.aborted && performance.now() >= deadline) {
        expire()
      }
      controller.signal.throwIfAborted()
    }
    const timer = setTimeout(expire, Math.ceil(deadline - performance.now()))
    timer.unref()

    let waiting: WaitingRequest | undefined
    let activeBytes: number | undefined
    let released = false

    const cancelWaiting = (): void => {
      if (waiting) {
        this.removeWaiter(waiting)
        waiting.reject(controller.signal.reason)
        waiting = undefined
        this.pump()
      }
    }
    controller.signal.addEventListener('abort', cancelWaiting, { once: true })

    const release = (): void => {
      if (released) {
        return
      }
      released = true
      if (waiting) {
        controller.abort()
      }
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', forwardAbort)
      controller.signal.removeEventListener('abort', cancelWaiting)
      this.inFlight -= 1
      if (activeBytes !== undefined) {
        this.active -= 1
        this.activeBytes -= activeBytes
      }
      this.pump()
    }

    const lease: RequestLease = { signal: controller.signal, startedAt, checkActive, release }
    return {
      ...lease,
      admit: async (byteLength): Promise<RequestLease> => {
        checkActive()
        if (released || waiting || activeBytes !== undefined) {
          throw new Error('The image request reservation cannot be admitted twice.')
        }
        this.validateBytes(byteLength)
        return new Promise<RequestLease>((resolve, reject) => {
          let queuedAt: number | undefined
          const request: WaitingRequest = {
            byteLength,
            grant: (): void => {
              waiting = undefined
              try {
                checkActive()
              } catch (error) {
                reject(error)
                return
              }
              activeBytes = byteLength
              this.active += 1
              this.activeBytes += byteLength
              if (admission.hasSubscribers) {
                admission.publish({
                  waitMs: queuedAt === undefined ? 0 : performance.now() - queuedAt,
                })
              }
              resolve(lease)
            },
            reject,
          }
          if (this.queue.length === 0 && this.hasCapacity(byteLength)) {
            request.grant()
          } else if (this.queue.length >= this.options.maxWaiting) {
            reject(busy())
          } else {
            queuedAt = performance.now()
            waiting = request
            this.queue.push(request)
          }
        })
      },
    }
  }

  async acquire(byteLength: number, options: DeadlineOptions = {}): Promise<RequestLease> {
    this.validateBytes(byteLength)
    const reservation = this.reserve(options)
    try {
      return await reservation.admit(byteLength)
    } catch (error) {
      reservation.release()
      throw error
    }
  }

  private validateBytes(byteLength: number): void {
    const limit = Math.min(this.options.maxRequestBytes, this.options.maxActiveBytes)
    if (!Number.isSafeInteger(byteLength) || byteLength < 0 || byteLength > limit) {
      throw new PublicImageError(
        'INPUT_LIMIT',
        'Image references exceed the local resource budget.',
        'Reduce the image count or compress the reference images.'
      )
    }
  }

  private hasCapacity(byteLength: number): boolean {
    return (
      this.active < this.options.maxActive &&
      this.activeBytes + byteLength <= this.options.maxActiveBytes
    )
  }

  private removeWaiter(request: WaitingRequest): void {
    const index = this.queue.indexOf(request)
    if (index >= 0) {
      this.queue.splice(index, 1)
    }
  }

  private pump(): void {
    for (
      let head = this.queue[0];
      head && this.hasCapacity(head.byteLength);
      head = this.queue[0]
    ) {
      this.queue.shift()
      head.grant()
    }
  }
}
