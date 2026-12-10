import { UpstreamImageError } from '../api/errorClassification.js'
import { buildPublicImageError } from '../business/responseBuilder.js'
import type { McpToolResponse } from '../types/mcp.js'
import {
  InputValidationError,
  PublicImageError,
  ReferenceInputError,
  SecurityError,
} from '../utils/errors.js'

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
  if (error instanceof ReferenceInputError) {
    return buildPublicImageError({
      code: 'INVALID_INPUT',
      message: error.message,
      suggestion: error.suggestion,
      details: { ...details, inputIndex: error.inputIndex },
    })
  }
  if (error instanceof InputValidationError || error instanceof SecurityError) {
    return buildPublicImageError({
      code: 'INVALID_INPUT',
      message: 'The image arguments or paths are invalid.',
      suggestion: 'Check the input options and provide valid, stable local paths.',
    })
  }
  return buildPublicImageError({
    code: 'INTERNAL_ERROR',
    message: 'Image processing failed.',
    suggestion: 'Try again or contact the server administrator.',
  })
}

export const ErrorHandler = { handleImageError } as const
