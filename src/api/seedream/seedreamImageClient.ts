import type { NormalizedImage } from '../../types/image.js'
import { classifyImageStatus, UpstreamImageError } from '../errorClassification.js'
import type { ResolvedImageJob } from '../imageClient.js'
import { createImageFetch, normalizeBase64Image, readImageResponseJson } from '../imageTransport.js'
import { toBase64 } from '../inputImages.js'

function validatePixelSize(size: string): boolean {
  const match = /^([1-9][0-9]*)x([1-9][0-9]*)$/u.exec(size)
  if (!match) {
    return false
  }
  const width = Number(match[1])
  const height = Number(match[2])
  if (!width || !height) {
    return false
  }
  const pixels = width * height
  const ratio = Math.max(width, height) / Math.min(width, height)
  return pixels >= 921_600 && pixels <= 4_624_220 && ratio <= 16
}

/** Ratio hints are advisory only for tier sizes; explicit pixels carry their ratio. */
function promptForJob(job: ResolvedImageJob, size: string | undefined): string {
  const aspectRatio = job.nativeParams['aspectRatio']
  if (typeof aspectRatio !== 'string' || (size !== undefined && validatePixelSize(size))) {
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
    throw new UpstreamImageError(
      'UPSTREAM_FAILURE',
      'Transparent Seedream editing needs one PNG reference with alpha.'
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
  const prompt = promptForJob(job, size)
  const transparent = params['transparentBackground'] === true
  assertTransparentReference(job)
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
    optimize_prompt_options: { mode: params['optimizePromptMode'] ?? 'standard' },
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
  const format = job.nativeParams['outputFormat'] === 'png' ? 'png' : undefined
  return normalizeBase64Image(readSingleImage(payload), {
    ...(format && { outputFormat: format }),
    ...(job.capabilities.limits?.maxImageBytes !== undefined && {
      maxImageBytes: job.capabilities.limits.maxImageBytes,
    }),
  })
}
