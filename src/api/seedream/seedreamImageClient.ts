import type { NormalizedImage } from '../../types/image.js'
import { PublicImageError } from '../../utils/errors.js'
import { classifyImageStatus, UpstreamImageError } from '../errorClassification.js'
import type { ResolvedImageJob } from '../imageClient.js'
import { createImageFetch, normalizeJobImage, readImageResponseJson } from '../imageTransport.js'
import { toBase64 } from '../inputImages.js'

/** Ratio hints are advisory only for tier sizes; explicit pixels carry their ratio. */
function promptForJob(job: ResolvedImageJob): string {
  const aspectRatio = job.nativeParams['aspectRatio']
  if (typeof aspectRatio !== 'string') {
    return job.prompt
  }
  const [width, height] = aspectRatio.split(':').map(Number)
  return `${job.prompt}\n\nOutput aspect ratio: ${width}:${height}.`
}

function assertTransparentReference(job: ResolvedImageJob): void {
  if (job.nativeParams['transparentBackground'] !== true) {
    return
  }
  if (job.references.length !== 1 || job.references[0]?.hasAlpha !== true) {
    throw new PublicImageError(
      'INVALID_INPUT',
      'Transparent Seedream editing needs one PNG reference with alpha.',
      'Provide one PNG with an alpha channel or omit transparentBackground.'
    )
  }
}

function buildBody(job: ResolvedImageJob): Record<string, unknown> {
  const params = job.nativeParams
  const images = job.references.map(
    (reference) => `data:${reference.mimeType};base64,${toBase64(reference.data)}`
  )
  const outputFormat =
    params['outputFormat'] === 'png' || params['outputFormat'] === 'jpeg'
      ? params['outputFormat']
      : undefined
  const size = typeof params['size'] === 'string' ? params['size'] : undefined
  const prompt = promptForJob(job)
  const transparent = params['transparentBackground'] === true
  const imageField: Record<string, unknown> = {}
  if (images.length === 1) {
    imageField['image'] = images[0]
  } else if (images.length > 1) {
    imageField['image'] = images
  }
  return {
    model: job.config.model,
    prompt,
    ...imageField,
    ...(size && { size }),
    response_format: 'b64_json',
    // Omitting output_format lets Seedream use its JPEG default; honour explicit PNG/JPEG.
    ...(outputFormat && { output_format: outputFormat }),
    stream: false,
    watermark: false,
    ...(params['optimizePromptMode'] !== undefined && {
      optimize_prompt_options: { mode: params['optimizePromptMode'] },
    }),
    ...(transparent && { background: 'transparent' }),
  }
}

function readSingleImage(payload: unknown): string {
  if (
    typeof payload !== 'object' ||
    payload === null ||
    !('data' in payload) ||
    !Array.isArray(payload.data) ||
    payload.data.length !== 1
  ) {
    throw new UpstreamImageError('UPSTREAM_RESPONSE', 'Seedream must return exactly one image.')
  }
  const item: unknown = payload.data[0]
  if (
    typeof item !== 'object' ||
    item === null ||
    !('b64_json' in item) ||
    typeof item.b64_json !== 'string'
  ) {
    throw new UpstreamImageError('UPSTREAM_RESPONSE', 'Seedream returned no base64 image.')
  }
  return item.b64_json
}

/** Execute one Seedream request through the shared bounded HTTP boundary. */
export async function executeSeedreamImage(job: ResolvedImageJob): Promise<NormalizedImage> {
  job.signal.throwIfAborted()
  assertTransparentReference(job)
  const base = job.config.baseUrl.replace(/\/$/u, '')
  const url = `${base}/images/generations`
  const fetchBounded = createImageFetch({
    signal: job.signal,
    ...(job.capabilities.limits?.maxResponseBodyBytes !== undefined && {
      maxResponseBodyBytes: job.capabilities.limits.maxResponseBodyBytes,
    }),
  })
  const response = await fetchBounded(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${job.config.apiKey}`,
    },
    body: JSON.stringify(buildBody(job)),
    signal: job.signal,
  })
  if (!response.ok) {
    throw classifyImageStatus(response.status)
  }
  const payload = await readImageResponseJson(response, job.signal)
  const format = job.nativeParams['outputFormat']
  return normalizeJobImage(job, readSingleImage(payload), {
    ...((format === 'png' || format === 'jpeg') && { outputFormat: format }),
    transparentBackground: job.nativeParams['transparentBackground'] === true,
  })
}
