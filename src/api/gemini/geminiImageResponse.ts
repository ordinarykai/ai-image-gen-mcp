import { classifyImageStatus, UpstreamImageError } from '../errorClassification.js'
import { summarizeUpstreamError, type UpstreamRequestContext } from '../upstreamDiagnostics.js'

interface InlineImage {
  readonly data: string
  readonly mimeType: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readInlineImage(part: unknown): InlineImage | undefined {
  if (!isRecord(part) || !Object.hasOwn(part, 'inlineData')) {
    return undefined
  }
  const inline = part['inlineData']
  if (
    !isRecord(inline) ||
    typeof inline['data'] !== 'string' ||
    typeof inline['mimeType'] !== 'string'
  ) {
    throw new UpstreamImageError('UPSTREAM_RESPONSE', 'Gemini returned invalid inline image data.')
  }
  return { data: inline['data'], mimeType: inline['mimeType'] }
}

function readCandidates(raw: unknown, context: UpstreamRequestContext): unknown[] {
  const payload = isRecord(raw) && isRecord(raw['response']) ? raw['response'] : raw
  if (!isRecord(payload)) {
    throw new UpstreamImageError('UPSTREAM_RESPONSE', 'Gemini returned an invalid response.')
  }
  const failure = payload['error']
  if (isRecord(failure)) {
    const status = failure['code'] ?? failure['status']
    if (typeof status === 'number' && status >= 400 && status <= 599) {
      throw classifyImageStatus(status, summarizeUpstreamError(failure, context))
    }
    throw new UpstreamImageError('UPSTREAM_RESPONSE', 'Gemini returned an error response.')
  }
  const feedback = payload['promptFeedback']
  if (isRecord(feedback) && typeof feedback['blockReason'] === 'string') {
    throw new UpstreamImageError('UPSTREAM_RESPONSE', 'Gemini blocked the image request.')
  }
  const candidates = payload['candidates']
  if (!Array.isArray(candidates)) {
    throw new UpstreamImageError('UPSTREAM_RESPONSE', 'Gemini returned no candidates.')
  }
  return candidates
}

function readParts(candidate: unknown): unknown[] {
  if (!isRecord(candidate)) {
    return []
  }
  const reason = candidate['finishReason']
  if (reason !== undefined && reason !== 'STOP') {
    throw new UpstreamImageError('UPSTREAM_RESPONSE', 'Gemini stopped the image request.')
  }
  const content = candidate['content']
  return isRecord(content) && Array.isArray(content['parts']) ? content['parts'] : []
}

/** Select exactly one declared inline image before allocating its decoded buffer. */
export function readGeminiInlineImage(raw: unknown, context: UpstreamRequestContext): InlineImage {
  let image: InlineImage | undefined
  for (const candidate of readCandidates(raw, context)) {
    for (const part of readParts(candidate)) {
      const inline = readInlineImage(part)
      if (!inline) {
        continue
      }
      if (image) {
        throw new UpstreamImageError('UPSTREAM_RESPONSE', 'Gemini returned multiple images.')
      }
      image = inline
    }
  }
  if (!image) {
    throw new UpstreamImageError('UPSTREAM_RESPONSE', 'Gemini must return exactly one image.')
  }
  return image
}
