import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { GeneratedImageResult } from '../api/imageClient.js'
import { IMAGE_REQUEST_TIMEOUT_MS } from '../types/image.js'
import type { McpToolResponse, ResourceContent } from '../types/mcp.js'
import { BaseError, type PublicErrorCode, PublicImageError } from '../utils/errors.js'
import { sanitizeText } from '../utils/logger.js'
import { getMimeTypeFromExtension, SUPPORTED_MIME_TYPES } from '../utils/mimeUtils.js'

const UNKNOWN_ERROR_CODE = 'UNKNOWN_ERROR'
const DEFAULT_ERROR_SUGGESTION = 'Please try again or contact support if the problem persists'
const PUBLIC_RESPONSE_LIMIT = 2048
const MAX_PROCESSING_TIME_MS = IMAGE_REQUEST_TIMEOUT_MS
const PUBLIC_ERROR_CODES = new Set<PublicErrorCode>([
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

function encodePublicResponse(error: PublicError): McpToolResponse {
  const publicError = {
    code: PUBLIC_ERROR_CODES.has(error.code) ? error.code : 'UPSTREAM_FAILURE',
    message: textValue(error.message, 160),
    suggestion: textValue(error.suggestion, 200),
    ...(publicDetails(error.details) && { details: publicDetails(error.details) }),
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
  const candidate = buildPublishedImageResponse({
    ...image,
    processingTime: MAX_PROCESSING_TIME_MS,
  })
  if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') > PUBLIC_RESPONSE_LIMIT) {
    throw new PublicImageError(
      'INPUT_LIMIT',
      'The image file reference is too long.',
      'Shorten IMAGE_OUTPUT_DIR or fileName before requesting an image.'
    )
  }
}

/** The MCP text response remains within budget even when a public field is untrusted or oversized. */
function normalizePublicResponse(response: McpToolResponse, error?: PublicError): McpToolResponse {
  if (Buffer.byteLength(JSON.stringify(response), 'utf8') <= PUBLIC_RESPONSE_LIMIT) {
    return response
  }
  return encodePublicResponse(error ?? RESPONSE_BUDGET_ERROR)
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
  return normalizePublicResponse(response)
}

/** Map classified errors to the single bounded error shape exposed by generate_image. */
export function buildPublicImageError(error: PublicError): McpToolResponse {
  return normalizePublicResponse(encodePublicResponse(error), RESPONSE_BUDGET_ERROR)
}

export interface UnknownErrorFallback {
  code: string
  suggestion: string
}

const DEFAULT_UNKNOWN_ERROR_FALLBACK: UnknownErrorFallback = {
  code: UNKNOWN_ERROR_CODE,
  suggestion: DEFAULT_ERROR_SUGGESTION,
}

/**
 * Context keys safe to surface in MCP error responses. Anything not on this
 * list (notably `prompt`, which the caller already supplied, and any future
 * additions) stays out of the wire format.
 */
const SAFE_CONTEXT_KEYS = ['provider', 'stage', 'statusCode'] as const

/**
 * Project an error's context object into a sanitized subset suitable for
 * inclusion in caller-visible error responses. The upstream API message is
 * passed through the logger's redaction patterns before exposure.
 */
function buildPublicDetails(error: BaseError): Record<string, unknown> | undefined {
  const context = error.context ?? {}

  const details: Record<string, unknown> = {}

  for (const key of SAFE_CONTEXT_KEYS) {
    if (context[key] !== undefined) {
      details[key] = context[key]
    }
  }

  const statusCode =
    context['statusCode'] ?? Reflect.get(error, 'statusCode') ?? context['upstreamStatus']
  if (typeof statusCode === 'number') {
    details['statusCode'] = statusCode
  }

  if (typeof context['upstreamMessage'] === 'string') {
    details['upstreamMessage'] = sanitizeText(context['upstreamMessage'])
  }

  return Object.keys(details).length > 0 ? details : undefined
}

function resolveMimeType(metadataMimeType: string, filePath: string): string {
  if (metadataMimeType && SUPPORTED_MIME_TYPES.includes(metadataMimeType)) {
    return metadataMimeType
  }
  const ext = path.extname(filePath).toLowerCase()
  return getMimeTypeFromExtension(ext)
}

function convertErrorToStructured(
  error: Error,
  unknownFallback: UnknownErrorFallback
): {
  code: string
  message: string
  suggestion: string
  timestamp: string
  details?: Record<string, unknown>
} {
  const baseError = {
    timestamp: new Date().toISOString(),
  }

  if (error instanceof BaseError) {
    const details = buildPublicDetails(error)
    return {
      ...baseError,
      code: error.code,
      message: sanitizeText(error.message),
      suggestion: error.suggestion,
      ...(details && { details }),
    }
  }

  return {
    ...baseError,
    code: unknownFallback.code,
    message: sanitizeText(error.message || 'An unknown error occurred'),
    suggestion: unknownFallback.suggestion,
  }
}

export function buildSuccessResponse(
  generationResult: GeneratedImageResult,
  filePath: string,
  report: Pick<ResourceContent['metadata'], 'processingTime' | 'contextMethod'>
): McpToolResponse {
  const mimeType = resolveMimeType(generationResult.metadata.mimeType, filePath)
  const fileName = path.basename(filePath)

  const resourceContent: ResourceContent = {
    type: 'resource',
    resource: {
      uri: pathToFileURL(filePath).href,
      name: fileName,
      mimeType,
    },
    metadata: {
      model: generationResult.metadata.model,
      ...(generationResult.metadata.provider && {
        provider: generationResult.metadata.provider,
      }),
      processingTime: report.processingTime,
      contextMethod: report.contextMethod,
      timestamp: generationResult.metadata.timestamp.toISOString(),
    },
  }

  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(resourceContent),
      },
    ],
    isError: false,
  }
}

export function buildErrorResponse(
  error: Error,
  unknownFallback: UnknownErrorFallback = DEFAULT_UNKNOWN_ERROR_FALLBACK
): McpToolResponse {
  const structuredError = {
    error: convertErrorToStructured(error, unknownFallback),
  }

  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(structuredError),
      },
    ],
    isError: true,
  }
}
