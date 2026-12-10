import { Readable } from 'node:stream'
import OpenAI, { toStreamingFile } from 'openai'
import type {
  ImageEditParamsNonStreaming,
  ImageGenerateParamsNonStreaming,
} from 'openai/resources/images'
import type { NormalizedImage } from '../../types/image.js'
import { IMAGE_REQUEST_TIMEOUT_MS } from '../../types/image.js'
import { UpstreamImageError } from '../errorClassification.js'
import type { ResolvedImageJob } from '../imageClient.js'
import { createImageFetch, normalizeBase64Image, readImageResponseJson } from '../imageTransport.js'

type OpenAIQuality = 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

function readQuality(value: unknown): OpenAIQuality {
  if (
    value === 'auto' ||
    value === 'low' ||
    value === 'medium' ||
    value === 'high' ||
    value === 'xhigh' ||
    value === 'max'
  ) {
    return value
  }
  throw new UpstreamImageError('UPSTREAM_FAILURE', 'Invalid bound OpenAI quality.')
}

function readOutputFormat(value: unknown): 'png' | 'jpeg' {
  return value === 'jpeg' ? 'jpeg' : 'png'
}

interface SharedParams {
  readonly model: string
  readonly prompt: string
  readonly n: number
  readonly quality: OpenAIQuality
  readonly size: string
  readonly output_format: 'png' | 'jpeg'
  readonly background?: 'transparent'
}

function sharedParams(job: ResolvedImageJob): SharedParams {
  const params = job.nativeParams
  return {
    model: job.config.model,
    prompt: job.prompt,
    n: 1,
    quality: readQuality(params['quality']),
    size: String(params['size']),
    output_format: readOutputFormat(params['output_format']),
    ...(params['background'] === 'transparent' && { background: 'transparent' as const }),
  }
}

function imageRequest(job: ResolvedImageJob): ImageGenerateParamsNonStreaming {
  return sharedParams(job)
}

/** Ordered reference files become in-order multipart entries via a streaming upload. */
function editRequest(job: ResolvedImageJob): ImageEditParamsNonStreaming {
  if (job.references.length === 0) {
    throw new UpstreamImageError('UPSTREAM_FAILURE', 'OpenAI editing requires a reference image.')
  }
  const image = job.references.map((reference, index) =>
    toStreamingFile(
      Readable.from(reference.data),
      `input-${index + 1}.${extensionFor(reference.mimeType)}`,
      {
        type: reference.mimeType,
      }
    )
  )
  return { ...sharedParams(job), image }
}

function extensionFor(mimeType: string): string {
  if (mimeType === 'image/jpeg') {
    return 'jpg'
  }
  if (mimeType === 'image/webp') {
    return 'webp'
  }
  return 'png'
}

function readSingleImage(payload: unknown): string {
  if (
    typeof payload !== 'object' ||
    payload === null ||
    !('data' in payload) ||
    !Array.isArray(payload.data) ||
    payload.data.length !== 1
  ) {
    throw new UpstreamImageError('UPSTREAM_RESPONSE', 'OpenAI must return exactly one image.')
  }
  const item: unknown = payload.data[0]
  if (
    typeof item !== 'object' ||
    item === null ||
    !('b64_json' in item) ||
    typeof item.b64_json !== 'string'
  ) {
    throw new UpstreamImageError('UPSTREAM_RESPONSE', 'OpenAI returned no base64 image.')
  }
  return item.b64_json
}

function createClient(job: ResolvedImageJob): OpenAI {
  return new OpenAI({
    apiKey: job.config.apiKey,
    baseURL: job.config.baseUrl,
    maxRetries: 0,
    timeout: IMAGE_REQUEST_TIMEOUT_MS,
    fetch: createImageFetch({
      signal: job.signal,
      ...(job.capabilities.limits?.maxResponseBodyBytes !== undefined && {
        maxResponseBodyBytes: job.capabilities.limits.maxResponseBodyBytes,
      }),
    }),
  })
}

async function normalizeResponse(
  job: ResolvedImageJob,
  response: Response
): Promise<NormalizedImage> {
  const payload = await readImageResponseJson(response, job.signal)
  const format = readOutputFormat(job.nativeParams['output_format'])
  return normalizeBase64Image(readSingleImage(payload), {
    outputFormat: format,
    ...(job.capabilities.limits?.maxImageBytes !== undefined && {
      maxImageBytes: job.capabilities.limits.maxImageBytes,
    }),
  })
}

/** Execute one request through the SDK and the shared bounded HTTP boundary. */
export async function executeOpenAIImage(job: ResolvedImageJob): Promise<NormalizedImage> {
  job.signal.throwIfAborted()
  const client = createClient(job)
  const response =
    job.operation === 'edit'
      ? await client.images.edit(editRequest(job), { signal: job.signal }).asResponse()
      : await client.images.generate(imageRequest(job), { signal: job.signal }).asResponse()
  return normalizeResponse(job, response)
}
