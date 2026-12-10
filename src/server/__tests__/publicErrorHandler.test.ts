import { describe, expect, it } from 'vitest'
import { UpstreamImageError } from '../../api/errorClassification.js'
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
})
