import { describe, expect, it } from 'vitest'
import { buildPublicImageError } from '../../business/responseBuilder.js'
import { PublicImageError } from '../../utils/errors.js'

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
    const response = buildPublicImageError(error)
    const json = JSON.stringify(response)
    expect(Buffer.byteLength(json, 'utf8')).toBeLessThanOrEqual(2048)
    expect(json).not.toContain('private')
    const payload = JSON.parse(response.content[0]?.text ?? '{}')
    expect(payload.error.details.statusCode).toBe(401)
  })
})
