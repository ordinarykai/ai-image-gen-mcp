import type { NormalizedImage } from '../../types/image.js'
import { classifyImageStatus } from '../errorClassification.js'
import type { ResolvedImageJob } from '../imageClient.js'
import { createImageFetch, normalizeJobImage, readImageResponseJson } from '../imageTransport.js'
import { readGeminiInlineImage } from './geminiImageResponse.js'
import { buildGeminiBody, checkGeminiBodyBudget } from './geminiRequest.js'

/** Execute one Gemini generateContent request through the shared bounded HTTP boundary. */
export async function executeGeminiImage(job: ResolvedImageJob): Promise<NormalizedImage> {
  job.signal.throwIfAborted()
  const budget = checkGeminiBodyBudget(
    job.prompt,
    job.nativeParams,
    job.references.map(({ data, mimeType }) => ({ byteLength: data.length, mimeType })),
    job.capabilities.limits?.maxRequestBodyBytes
  )
  if (!budget.success) {
    throw budget.error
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
    body: JSON.stringify(buildGeminiBody(job.prompt, job.nativeParams, job.references)),
    signal: job.signal,
  })
  if (!response.ok) {
    throw classifyImageStatus(response.status)
  }
  const payload = await readImageResponseJson(response, job.signal)
  const image = readGeminiInlineImage(payload)
  return normalizeJobImage(job, image.data, {
    declaredMimeType: image.mimeType,
    transparentBackground: job.nativeParams['transparentBackground'] === true,
    ...(job.nativeParams['outputFormat'] !== undefined && {
      outputFormat: job.nativeParams['outputFormat'] === 'jpeg' ? 'jpeg' : 'png',
    }),
  })
}
