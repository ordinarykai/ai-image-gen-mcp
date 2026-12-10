import { createHash } from 'node:crypto'
import type { ImageMimeType, NormalizedImage } from '../types/image.js'
import { MAX_OUTPUT_IMAGE_BYTES, MAX_RESPONSE_BYTES } from '../types/image.js'
import type { ImageOutputFormat } from '../types/mcp.js'
import {
  getMimeTypeForOutputFormat,
  inspectImage,
  matchesImageDataMimeType,
} from '../utils/mimeUtils.js'
import {
  classifyImageStatus,
  classifyNetworkFailure,
  UpstreamImageError,
} from './errorClassification.js'
import type { ResolvedImageJob } from './imageClient.js'
import { summarizeErrorBody, type UpstreamRequestContext } from './upstreamDiagnostics.js'

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const MAX_ERROR_BODY_BYTES = 32 * 1024

type ImageInspection = NonNullable<ReturnType<typeof inspectImage>>

interface ImageProof {
  readonly inspection: ImageInspection
  readonly digest: Buffer
}

// Keep the proof with this result object and check the bytes again at publication.
const verifiedImages = new WeakMap<NormalizedImage, ImageProof>()

function imageDigest(data: Buffer): Buffer {
  return createHash('sha256').update(data).digest()
}

function byteLimit(maximum: number, configured = maximum): number {
  if (!Number.isSafeInteger(configured) || configured < 0) {
    throw new RangeError('Image byte limits must be nonnegative safe integers.')
  }
  return Math.min(maximum, configured)
}

interface ImageFormatCheck {
  readonly maxImageBytes?: number
  readonly declaredMimeType?: string
  readonly outputFormat?: ImageOutputFormat
  readonly responseMimeTypes?: readonly ImageMimeType[]
  readonly transparentBackground?: boolean
}

function invalidResponse(message: string): UpstreamImageError {
  return new UpstreamImageError('UPSTREAM_RESPONSE', message)
}

function validateImageFormat(image: ImageInspection, options: ImageFormatCheck): void {
  const { mimeType } = image
  if (options.declaredMimeType !== undefined && options.declaredMimeType !== mimeType) {
    throw invalidResponse('The image does not match its declared MIME type.')
  }
  if (options.outputFormat && getMimeTypeForOutputFormat(options.outputFormat) !== mimeType) {
    throw invalidResponse('The image does not match the requested format.')
  }
  if (options.responseMimeTypes && !options.responseMimeTypes.includes(mimeType)) {
    throw invalidResponse('The model returned an unsupported image format.')
  }
  if (options.transparentBackground && !image.hasAlpha) {
    throw invalidResponse('The provider did not return a PNG with transparency.')
  }
}

/** Check the byte budget and format assertions, reusing a byte-bound proof when available. */
export function normalizeImage(
  input: Buffer | NormalizedImage,
  options: ImageFormatCheck = {}
): NormalizedImage {
  const data = Buffer.isBuffer(input) ? input : input.data
  if (data.length > byteLimit(MAX_OUTPUT_IMAGE_BYTES, options.maxImageBytes)) {
    throw invalidResponse('The image exceeds the decoded size limit.')
  }
  const proof = Buffer.isBuffer(input) ? undefined : verifiedImages.get(input)
  if (proof && !proof.digest.equals(imageDigest(data))) {
    throw invalidResponse('The image changed after validation.')
  }
  const image = proof?.inspection ?? inspectImage(data, true)
  if (!image) {
    if (matchesImageDataMimeType(data, 'image/jpeg')) {
      throw invalidResponse('The image has invalid JPEG tables or scan data.')
    }
    throw invalidResponse('The image has an unsupported container or invalid PNG image data.')
  }
  validateImageFormat(image, options)
  if (proof && !Buffer.isBuffer(input)) {
    return input
  }
  const result = Object.freeze({ data, mimeType: image.mimeType })
  verifiedImages.set(result, { inspection: image, digest: imageDigest(data) })
  return result
}

function base64Length(encoded: string): number {
  const length = encoded.length
  if (!length || length % 4 !== 0) {
    throw invalidResponse('The upstream image is not valid Base64.')
  }
  const padding = encoded.endsWith('==') ? 2 : Number(encoded.endsWith('='))
  const last = BASE64_ALPHABET.indexOf(encoded.charAt(length - padding - 1))
  if (last < 0 || (padding === 2 && (last & 15) !== 0) || (padding === 1 && (last & 3) !== 0)) {
    throw invalidResponse('The upstream image is not valid Base64.')
  }
  return (length / 4) * 3 - padding
}

/** Accept only canonical Base64 and reject an oversized decoded length before allocation. */
export function normalizeBase64Image(
  encoded: string,
  options: ImageFormatCheck = {}
): NormalizedImage {
  const length = base64Length(encoded)
  if (length > byteLimit(MAX_OUTPUT_IMAGE_BYTES, options.maxImageBytes)) {
    throw invalidResponse('The image exceeds the decoded size limit.')
  }
  const invalid = /[^A-Za-z0-9+/]/u.exec(encoded)
  const alphabetLength = encoded.length - ((encoded.length / 4) * 3 - length)
  if (invalid && invalid.index < alphabetLength) {
    throw invalidResponse('The upstream image is not valid Base64.')
  }
  const data = Buffer.from(encoded, 'base64')
  if (data.length !== length) {
    throw invalidResponse('The upstream image is not valid Base64.')
  }
  return normalizeImage(data, options)
}

export function normalizeJobImage(
  job: ResolvedImageJob,
  encoded: string,
  options: Omit<ImageFormatCheck, 'responseMimeTypes' | 'maxImageBytes'> = {}
): NormalizedImage {
  job.signal.throwIfAborted()
  const operation = job.capabilities[job.operation]
  if (!operation) {
    throw invalidResponse('No image response contract exists for this operation.')
  }
  const maxImageBytes = job.capabilities.limits?.maxImageBytes
  return normalizeBase64Image(encoded, {
    ...(job.outputFormat && { outputFormat: job.outputFormat }),
    ...options,
    responseMimeTypes: operation.responseMimeTypes,
    ...(maxImageBytes !== undefined && { maxImageBytes }),
  })
}

function expectedLength(response: Response, limit: number): number | undefined {
  const value = response.headers.get('content-length')
  if (value === null) {
    return undefined
  }
  const length = Number(value)
  if (!/^\d+$/u.test(value) || !Number.isSafeInteger(length)) {
    throw invalidResponse('The upstream sent an invalid Content-Length.')
  }
  const encoding = response.headers.get('content-encoding')
  if (encoding && encoding.toLowerCase() !== 'identity') {
    return undefined
  }
  if (length > limit) {
    throw invalidResponse('The upstream response exceeds the body size limit.')
  }
  return length
}

function boundedBody(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  limit: number,
  expected: number | undefined
): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  let count = 0
  let closing: Promise<void> | undefined
  let removeAbortListener: (() => void) | undefined

  function close(): Promise<void> {
    removeAbortListener?.()
    closing ??= reader
      .cancel()
      .catch(() => undefined)
      .then(() => reader.releaseLock())
    return closing
  }

  function checkCompleteLength(): void {
    if (expected !== undefined && count !== expected) {
      throw invalidResponse('The upstream response length does not match Content-Length.')
    }
  }

  return new ReadableStream<Uint8Array>(
    {
      start(controller): void {
        function onAbort(): void {
          close()
            .then(() => controller.error(signal.reason))
            .catch(() => undefined)
        }
        removeAbortListener = (): void => signal.removeEventListener('abort', onAbort)
        signal.addEventListener('abort', onAbort, { once: true })
        if (signal.aborted) {
          onAbort()
        }
      },
      async pull(controller): Promise<void> {
        try {
          const chunk = await reader.read()
          signal.throwIfAborted()
          if (chunk.done) {
            await close()
            checkCompleteLength()
            controller.close()
            return
          }

          count += chunk.value.byteLength
          if (count > Math.min(limit, expected ?? limit)) {
            throw invalidResponse('The upstream response exceeds its body size limit.')
          }
          controller.enqueue(chunk.value)
        } catch (error) {
          await close()
          const failure =
            error instanceof UpstreamImageError
              ? error
              : invalidResponse('The upstream response body could not be read.')
          controller.error(signal.aborted ? signal.reason : failure)
        }
      },
      cancel: close,
    },
    { highWaterMark: 0 }
  )
}

async function readErrorBody(
  body: ReadableStream<Uint8Array> | null,
  signal: AbortSignal,
  limit: number
): Promise<string> {
  if (!body) {
    return ''
  }
  const reader = body.getReader()
  function cancel(): void {
    reader.cancel().catch(() => undefined)
  }
  signal.addEventListener('abort', cancel, { once: true })
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let text = ''
  let remaining = limit
  try {
    signal.throwIfAborted()
    while (remaining > 0) {
      const chunk = await reader.read()
      signal.throwIfAborted()
      if (chunk.done) {
        return text + decoder.decode()
      }
      text += decoder.decode(chunk.value.subarray(0, remaining), { stream: true })
      remaining -= chunk.value.byteLength
    }
    return text
  } catch {
    signal.throwIfAborted()
    return ''
  } finally {
    signal.removeEventListener('abort', cancel)
    if (!signal.aborted) {
      cancel()
    }
    reader.releaseLock()
  }
}

async function boundImageResponse(
  response: Response,
  signal: AbortSignal,
  limit: number,
  context?: UpstreamRequestContext
): Promise<Response> {
  try {
    signal.throwIfAborted()
    if (!response.ok) {
      const text = await readErrorBody(response.body, signal, Math.min(limit, MAX_ERROR_BODY_BYTES))
      throw classifyImageStatus(response.status, summarizeErrorBody(text, context))
    }
    const expected = expectedLength(response, limit)
    if (!response.body && expected) {
      throw invalidResponse('The upstream response body is missing.')
    }
    const body = response.body ? boundedBody(response.body, signal, limit, expected) : null
    return new Response(body, { status: response.status, headers: response.headers })
  } catch (error) {
    await response.body?.cancel().catch(() => undefined)
    throw error
  }
}

/** Use this for direct requests and as the SDK's custom fetch with SDK retries disabled. */
export function createImageFetch(
  options: {
    readonly maxResponseBodyBytes?: number
    readonly fetch?: typeof fetch
    readonly signal?: AbortSignal
    readonly errorContext?: UpstreamRequestContext
  } = {}
): typeof fetch {
  const transport = options.fetch ?? fetch
  const limit = byteLimit(MAX_RESPONSE_BYTES, options.maxResponseBodyBytes)
  return async (input, init): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input)
    if (url === 'data:,') {
      return new Response('')
    }
    // SDKs may wrap the request signal with their own timeout controller.
    const signal =
      options.signal ?? init?.signal ?? (input instanceof Request ? input.signal : undefined)
    if (!signal) {
      throw new Error('An image request requires its deadline signal.')
    }
    signal.throwIfAborted()
    const response = await transport(input, { ...init, signal, redirect: 'manual' }).catch(
      (error: unknown) => {
        signal.throwIfAborted()
        throw classifyNetworkFailure(error)
      }
    )
    return boundImageResponse(response, signal, limit, options.errorContext)
  }
}

/** Consume a bounded JSON body and preserve transport errors or request cancellation. */
export async function readImageResponseJson(
  response: Response,
  signal: AbortSignal
): Promise<unknown> {
  try {
    signal.throwIfAborted()
    const payload: unknown = await response.json()
    signal.throwIfAborted()
    return payload
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof UpstreamImageError) {
      throw error
    }
    throw invalidResponse('The upstream response did not contain valid JSON.')
  } finally {
    if (!response.bodyUsed) {
      await response.body?.cancel().catch(() => undefined)
    }
  }
}
