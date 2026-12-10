import { describe, expect, it } from 'vitest'
import { classifyNetworkFailure, UpstreamImageError } from '../../api/errorClassification.js'
import { openAIImageProvider } from '../../api/openai/capabilities.js'
import { PublicImageError } from '../../utils/errors.js'
import { ErrorHandler } from '../errorHandler.js'

describe('bounded public image error handling', () => {
  it('keeps only reviewed status and provider details', () => {
    const error = new PublicImageError(
      'UPSTREAM_AUTH',
      'Check the image credential.',
      'Update IMAGE_API_KEY.',
      {
        provider: 'openai',
        stage: 'execute',
        statusCode: 401,
        upstreamMessage: 'private',
      }
    )
    const response = ErrorHandler.handleImageError(error)
    const json = JSON.stringify(response)
    expect(Buffer.byteLength(json, 'utf8')).toBeLessThanOrEqual(2048)
    expect(json).not.toContain('private')
    const payload = JSON.parse(response.content[0]?.text ?? '{}')
    expect(payload.error.details.statusCode).toBe(401)
  })

  it('keeps raw upstream and unknown error messages private', () => {
    const upstream = ErrorHandler.handleImageError(
      new UpstreamImageError('UPSTREAM_RESPONSE', 'private upstream data', 502)
    )
    expect(JSON.parse(upstream.content[0]?.text ?? '{}')).toMatchObject({
      error: { code: 'UPSTREAM_RESPONSE', details: { statusCode: 502 } },
    })
    expect(JSON.stringify(upstream)).not.toContain('private')
    const unknown = ErrorHandler.handleImageError(new Error('private unexpected error'))
    expect(JSON.parse(unknown.content[0]?.text ?? '{}')).toMatchObject({
      error: { code: 'INTERNAL_ERROR' },
    })
    expect(JSON.stringify(unknown)).not.toContain('private')
  })

  it('uses a structured SDK error and ignores the exception message and stack', () => {
    const sdkError = Object.assign(new Error('private serialized response'), {
      status: 400,
      error: {
        code: 'safety_policy_violation',
        type: 'invalid_request_error',
        message: 'Your request was rejected as a result of our safety system.',
      },
    })
    const result = ErrorHandler.handleImageError(openAIImageProvider.classifyError(sdkError))
    expect(JSON.parse(result.content[0]?.text ?? '{}')).toMatchObject({
      error: {
        code: 'UPSTREAM_FAILURE',
        message:
          'Upstream request failed (HTTP 400, safety_policy_violation): Your request was rejected as a result of our safety system.',
        details: { httpStatus: 400, upstreamCode: 'safety_policy_violation' },
      },
    })
    expect(JSON.stringify(result)).not.toContain('private serialized response')
  })

  it('includes a recognized network code in the tool result', () => {
    const result = ErrorHandler.handleImageError(classifyNetworkFailure({ code: 'ETIMEDOUT' }))
    expect(JSON.parse(result.content[0]?.text ?? '{}')).toMatchObject({
      error: {
        code: 'UPSTREAM_FAILURE',
        message: expect.stringContaining('ETIMEDOUT'),
        details: { networkCode: 'ETIMEDOUT' },
      },
    })
  })

  it('keeps an error identifier containing a short prompt and redacts the echoed word', () => {
    const error = openAIImageProvider.classifyError(
      { status: 400, error: { code: 'safety_policy_violation', message: 'Rejected "a".' } },
      { config: { apiKey: 'private-key' }, prompt: 'a' }
    )
    const result = ErrorHandler.handleImageError(error)
    expect(JSON.parse(result.content[0]?.text ?? '{}')).toMatchObject({
      error: {
        details: {
          upstreamCode: 'safety_policy_violation',
          upstreamMessage: 'Rejected "[REDACTED]".',
        },
      },
    })
  })
})
