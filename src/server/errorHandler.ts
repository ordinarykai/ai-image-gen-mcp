import { UpstreamImageError } from '../api/errorClassification.js'
import { buildErrorResponse, buildPublicImageError } from '../business/responseBuilder.js'
import type { McpToolResponse } from '../types/mcp.js'
import type { Result } from '../types/result.js'
import { Err, Ok } from '../types/result.js'
import { PublicImageError } from '../utils/errors.js'
import { Logger } from '../utils/logger.js'

const INTERNAL_ERROR_FALLBACK = {
  code: 'INTERNAL_ERROR',
  suggestion: 'Contact system administrator',
} as const

const logger = new Logger()

function handleError(error: Error): McpToolResponse {
  logger.error('error-handler', 'Error occurred', error, {
    errorType: error.constructor.name,
    stack: error.stack,
  })

  return buildErrorResponse(error, INTERNAL_ERROR_FALLBACK)
}

function handleImageError(
  error: unknown,
  details: Readonly<Record<string, unknown>> = {}
): McpToolResponse {
  if (error instanceof PublicImageError) {
    return buildPublicImageError({
      code: error.code,
      message: error.message,
      suggestion: error.suggestion,
      details: { ...error.details, ...details },
    })
  }
  if (error instanceof UpstreamImageError) {
    const diagnostics = {
      UPSTREAM_AUTH: [
        'The image endpoint refused access.',
        'Check IMAGE_API_KEY and the model permissions.',
      ],
      UPSTREAM_RATE_LIMIT: [
        'The image endpoint rate limited the request.',
        'Wait before retrying or check your quota.',
      ],
      UPSTREAM_FAILURE: [
        'The image request failed upstream.',
        'Check the configured endpoint and model, then retry.',
      ],
      UPSTREAM_RESPONSE: [
        'The image endpoint returned an invalid response.',
        'Check the endpoint and retry with supported image options.',
      ],
    } as const
    const [message, suggestion] = diagnostics[error.code]
    return buildPublicImageError({
      code: error.code,
      message,
      suggestion,
      details: { ...details, statusCode: error.statusCode },
    })
  }
  return buildPublicImageError({
    code: 'INTERNAL_ERROR',
    message: 'Image processing failed.',
    suggestion: 'Try again or contact the server administrator.',
  })
}

async function wrapWithResultType<T>(
  operation: () => Promise<T>,
  context?: string
): Promise<Result<T, Error>> {
  try {
    const result = await operation()
    return Ok(result)
  } catch (error) {
    const finalError = error instanceof Error ? error : new Error('Unknown error')

    if (context) {
      logger.error(context, 'Operation failed', finalError)
    }

    return Err(finalError)
  }
}

export const ErrorHandler = {
  handleError,
  handleImageError,
  wrapWithResultType,
} as const
