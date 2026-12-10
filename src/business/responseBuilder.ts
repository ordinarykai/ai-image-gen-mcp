import type { UpstreamImageError } from '../api/errorClassification.js'
import { truncateDiagnostic, type UpstreamDiagnostics } from '../api/upstreamDiagnostics.js'
import { IMAGE_REQUEST_TIMEOUT_MS } from '../types/image.js'
import type { McpToolResponse } from '../types/mcp.js'
import { type PublicErrorCode, PublicImageError } from '../utils/errors.js'

const PUBLIC_RESPONSE_LIMIT = 2048
const MAX_PROCESSING_TIME_MS = IMAGE_REQUEST_TIMEOUT_MS
const PUBLIC_ERROR_CODES = new Set<PublicErrorCode>([
  'INTERNAL_ERROR',
  'INVALID_INPUT',
  'UNSUPPORTED_OPTION',
  'INPUT_LIMIT',
  'BUSY',
  'TIMEOUT',
  'UPSTREAM_AUTH',
  'UPSTREAM_RATE_LIMIT',
  'UPSTREAM_FAILURE',
  'UPSTREAM_RESPONSE',
  'FILE_WRITE_FAILED',
])

export interface PublicError {
  readonly code: PublicErrorCode
  readonly message: string
  readonly suggestion: string
  readonly details?: Readonly<Record<string, unknown>>
}

export interface PublishedImage {
  readonly fileUri: string
  readonly fileName: string
  readonly mimeType: string
  readonly provider: string
  readonly model: string
  readonly processingTime: number
}

function textValue(value: string, maxLength: number): string {
  return value
    .replace(/\p{Cc}/gu, ' ')
    .trim()
    .slice(0, maxLength)
}

function publicDetails(
  details: Readonly<Record<string, unknown>> | undefined
): Record<string, unknown> | undefined {
  if (!details) {
    return undefined
  }
  const safe: Record<string, unknown> = {}
  const provider = details['provider']
  if (typeof provider === 'string' && /^[a-z][a-z0-9_-]{0,31}$/u.test(provider)) {
    safe['provider'] = provider
  }
  const stage = details['stage']
  if (
    stage === 'configuration' ||
    stage === 'preflight' ||
    stage === 'queue' ||
    stage === 'execute' ||
    stage === 'response' ||
    stage === 'write'
  ) {
    safe['stage'] = stage
  }
  const statusCode = details['statusCode']
  if (
    typeof statusCode === 'number' &&
    Number.isInteger(statusCode) &&
    statusCode >= 100 &&
    statusCode <= 599
  ) {
    safe['statusCode'] = statusCode
  }
  const inputIndex = details['inputIndex']
  if (
    typeof inputIndex === 'number' &&
    Number.isInteger(inputIndex) &&
    inputIndex >= 1 &&
    inputIndex <= 16
  ) {
    safe['inputIndex'] = inputIndex
  }
  return Object.keys(safe).length ? safe : undefined
}

function formatUpstreamMessage(
  fallback: string,
  httpStatus: number | undefined,
  { networkCode, upstreamCode, upstreamType }: UpstreamDiagnostics,
  summary?: string
): string {
  const status = httpStatus === undefined ? networkCode : `HTTP ${httpStatus}`
  const reason = upstreamCode === String(httpStatus) ? upstreamType : (upstreamCode ?? upstreamType)
  const qualifiers = [status, reason].filter(Boolean).join(', ')
  if (!qualifiers && !summary) {
    return fallback
  }
  const prefix = qualifiers ? `Upstream request failed (${qualifiers})` : 'Upstream request failed'
  return summary ? `${prefix}: ${summary}` : `${prefix}. ${fallback}`
}

function encodePublicResponse(
  error: PublicError,
  upstream?: UpstreamImageError,
  summary?: string
): McpToolResponse {
  const details = publicDetails(error.details)
  const statusCode = details?.['statusCode']
  const httpStatus = upstream && typeof statusCode === 'number' ? statusCode : undefined
  const diagnostics = upstream?.diagnostics ?? {}
  const { networkCode, upstreamCode, upstreamType } = diagnostics
  const fallback = textValue(error.message, 160)
  const diagnosticDetails = {
    ...details,
    ...(httpStatus && { httpStatus }),
    ...(networkCode && { networkCode }),
    ...(upstreamCode && { upstreamCode }),
    ...(upstreamType && { upstreamType }),
    ...(summary && { upstreamMessage: summary }),
  }
  const publicError = {
    code: PUBLIC_ERROR_CODES.has(error.code) ? error.code : 'UPSTREAM_FAILURE',
    message: formatUpstreamMessage(fallback, httpStatus, diagnostics, summary),
    suggestion: textValue(error.suggestion, 200),
    ...(Object.keys(diagnosticDetails).length && { details: diagnosticDetails }),
  }
  return {
    content: [{ type: 'text', text: JSON.stringify({ error: publicError }) }],
    isError: true,
  }
}

const RESPONSE_BUDGET_ERROR: PublicError = {
  code: 'INPUT_LIMIT',
  message: 'The MCP response exceeds its size limit.',
  suggestion: 'Shorten the output directory or file name and try again.',
}

/** Preflight the complete success result with the six-digit maximum duration. */
export function assertPublishedImageFits(image: Omit<PublishedImage, 'processingTime'>): void {
  buildPublishedImageResponse({
    ...image,
    processingTime: MAX_PROCESSING_TIME_MS,
  })
}

/** Serialize the contracted local-file reference and its publication metadata. */
export function buildPublishedImageResponse(image: PublishedImage): McpToolResponse {
  if (
    !Number.isSafeInteger(image.processingTime) ||
    image.processingTime < 0 ||
    image.processingTime > MAX_PROCESSING_TIME_MS
  ) {
    throw new PublicImageError(
      'TIMEOUT',
      'Image processing exceeded the request time limit.',
      'Retry with a shorter request.'
    )
  }
  const response: McpToolResponse = {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          resource: { uri: image.fileUri, name: image.fileName, mimeType: image.mimeType },
          metadata: {
            provider: image.provider,
            model: image.model,
            processingTime: image.processingTime,
          },
        }),
      },
    ],
    isError: false,
  }
  if (Buffer.byteLength(JSON.stringify(response), 'utf8') > PUBLIC_RESPONSE_LIMIT) {
    throw new PublicImageError(
      'INPUT_LIMIT',
      'The image file reference is too long.',
      'Shorten IMAGE_OUTPUT_DIR or fileName before requesting an image.'
    )
  }
  return response
}

/** Map classified errors to the single bounded error shape exposed by generate_image. */
export function buildPublicImageError(
  error: PublicError,
  upstream?: UpstreamImageError
): McpToolResponse {
  const summary = upstream?.diagnostics?.upstreamMessage
  if (summary) {
    for (let limit = 250; limit > 3; limit -= 16) {
      const response = encodePublicResponse(error, upstream, truncateDiagnostic(summary, limit))
      if (Buffer.byteLength(JSON.stringify(response), 'utf8') <= PUBLIC_RESPONSE_LIMIT) {
        return response
      }
    }
  }
  const response = encodePublicResponse(error, upstream)
  if (Buffer.byteLength(JSON.stringify(response), 'utf8') <= PUBLIC_RESPONSE_LIMIT) {
    return response
  }
  return upstream
    ? encodePublicResponse(
        { ...error, message: 'Check the image endpoint.', suggestion: '' },
        upstream
      )
    : encodePublicResponse(RESPONSE_BUDGET_ERROR)
}
