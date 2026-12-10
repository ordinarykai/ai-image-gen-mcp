import OpenAI from 'openai'
import type { ImageGenerateParamsNonStreaming } from 'openai/resources/images'
import type { NormalizedImage } from '../../types/image.js'
import { IMAGE_REQUEST_TIMEOUT_MS } from '../../types/image.js'
import { UpstreamImageError } from '../errorClassification.js'
import type { ResolvedImageJob } from '../imageClient.js'
import { createImageFetch, normalizeBase64Image, readImageResponseJson } from '../imageTransport.js'

function imageRequest(job: ResolvedImageJob): ImageGenerateParamsNonStreaming {
  const params = job.nativeParams
  // Native fields have been resolved and validated by the bound platform preflight.
  return {
    model: job.config.model,
    prompt: job.prompt,
    n: 1,
    quality: readQuality(params['quality']),
    size: String(params['size']),
    output_format: params['output_format'] === 'jpeg' ? 'jpeg' : 'png',
    ...(params['background'] === 'transparent' && { background: 'transparent' }),
  }
}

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

/** Execute one request through the SDK and the shared bounded HTTP boundary. */
export async function executeOpenAIImage(job: ResolvedImageJob): Promise<NormalizedImage> {
  job.signal.throwIfAborted()
  if (job.operation !== 'generate') {
    throw new UpstreamImageError(
      'UPSTREAM_FAILURE',
      'OpenAI editing transport has not been migrated.'
    )
  }
  const client = new OpenAI({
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
  const response = await client.images
    .generate(imageRequest(job), { signal: job.signal })
    .asResponse()
  const payload = await readImageResponseJson(response, job.signal)
  return normalizeBase64Image(readSingleImage(payload), {
    outputFormat: job.nativeParams['output_format'] === 'jpeg' ? 'jpeg' : 'png',
    ...(job.capabilities.limits?.maxImageBytes !== undefined && {
      maxImageBytes: job.capabilities.limits.maxImageBytes,
    }),
  })
}
