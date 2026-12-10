import type { NormalizedImage } from '../../types/image.js'
import { classifyImageStatus, UpstreamImageError } from '../errorClassification.js'
import type { ResolvedImageJob } from '../imageClient.js'
import { createImageFetch, normalizeImage, readImageResponseJson } from '../imageTransport.js'
import { assertInlineBudget, toBase64 } from '../inputImages.js'
import { interpretGeminiImageResponse } from './geminiImageResponse.js'

const THINKING_LEVEL: Readonly<Record<string, string>> = {
  minimal: 'MINIMAL',
  medium: 'MEDIUM',
  high: 'HIGH',
}

function partsFor(job: ResolvedImageJob): Record<string, unknown>[] {
  return [
    ...job.references.map((reference) => ({
      inlineData: { data: toBase64(reference.data), mimeType: reference.mimeType },
    })),
    { text: job.prompt },
  ]
}

function buildBody(job: ResolvedImageJob): Record<string, unknown> {
  const params = job.nativeParams
  const imageConfig: Record<string, unknown> = {
    ...(params['imageSize'] !== undefined && { imageSize: params['imageSize'] }),
    ...(params['aspectRatio'] !== undefined && { aspectRatio: params['aspectRatio'] }),
    ...(params['transparentBackground'] === true && { background: 'TRANSPARENT' }),
  }
  const generationConfig: Record<string, unknown> = {
    responseModalities: ['IMAGE'],
    ...(params['thinkingLevel'] !== undefined && {
      thinkingConfig: {
        thinkingLevel: THINKING_LEVEL[String(params['thinkingLevel'])] ?? 'MEDIUM',
      },
    }),
    ...(Object.keys(imageConfig).length > 0 && { imageConfig }),
    ...(params['outputFormat'] !== undefined && {
      responseFormat: {
        image: {
          mimeType: params['outputFormat'] === 'jpeg' ? 'IMAGE_JPEG' : 'IMAGE_PNG',
          delivery: 'INLINE',
        },
      },
    }),
  }
  return {
    contents: [{ role: 'user', parts: partsFor(job) }],
    generationConfig,
    ...(params['googleSearch'] === true && {
      tools: [{ googleSearch: { searchTypes: { webSearch: {}, imageSearch: {} } } }],
    }),
  }
}

/** Execute one Gemini generateContent request through the shared bounded HTTP boundary. */
export async function executeGeminiImage(job: ResolvedImageJob): Promise<NormalizedImage> {
  job.signal.throwIfAborted()
  const maxBody = job.capabilities.limits?.maxRequestBodyBytes
  if (maxBody !== undefined) {
    const estimate =
      Buffer.byteLength(JSON.stringify(buildBody({ ...job, references: [] })), 'utf8') +
      job.references.reduce(
        (total, reference) => total + Math.ceil(reference.data.length / 3) * 4,
        0
      )
    const budget = assertInlineBudget(
      job.references.map((reference, index) => ({
        inputIndex: index + 1,
        absolutePath: '',
        allowedMimeTypes: [reference.mimeType],
        identity: '',
        byteLength: reference.data.length,
      })),
      maxBody,
      estimate
    )
    if (!budget.success) {
      throw budget.error
    }
  }
  const base = job.config.baseUrl.replace(/\/$/u, '')
  const url = `${base}/v1beta/models/${encodeURIComponent(job.config.model)}:generateContent`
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
      'x-goog-api-key': job.config.apiKey,
    },
    body: JSON.stringify(buildBody(job)),
    signal: job.signal,
  })
  if (!response.ok) {
    throw classifyImageStatus(response.status)
  }
  const payload = await readImageResponseJson(response, job.signal)
  const interpreted = interpretGeminiImageResponse(payload)
  if (!interpreted.success) {
    const rawStatus =
      interpreted.error.context?.['statusCode'] ?? interpreted.error.context?.['rawErrorCode']
    const status = typeof rawStatus === 'number' ? rawStatus : undefined
    throw status === undefined
      ? new UpstreamImageError('UPSTREAM_RESPONSE', interpreted.error.message)
      : classifyImageStatus(status)
  }
  return normalizeImage(interpreted.data.imageData, {
    ...(job.capabilities.limits?.maxImageBytes !== undefined && {
      maxImageBytes: job.capabilities.limits.maxImageBytes,
    }),
    ...(job.nativeParams['outputFormat'] !== undefined && {
      outputFormat: job.nativeParams['outputFormat'] === 'jpeg' ? 'jpeg' : 'png',
    }),
  })
}
