import { describe, expect, it } from 'vitest'
import {
  assertPublishedImageFits,
  buildPublicImageError,
  buildPublishedImageResponse,
  type PublicError,
} from '../responseBuilder.js'

describe('normalizePublicResponse', () => {
  it('rejects an oversized URI during preflight and final result construction', () => {
    const image = {
      fileUri: `file:///tmp/${'%E5%9B%BE'.repeat(240)}.png`,
      fileName: 'image.png',
      mimeType: 'image/png',
      provider: 'openai',
      model: 'flare',
    }
    expect(() => assertPublishedImageFits(image)).toThrow(/file reference is too long/)
    expect(() => buildPublishedImageResponse({ ...image, processingTime: 30 })).toThrow(
      /file reference is too long/
    )
  })
  it('preserves a complete result under the UTF-8 MCP byte limit', () => {
    const image = {
      fileUri: 'file:///tmp/a.png',
      fileName: 'a.png',
      mimeType: 'image/png',
      provider: 'openai',
      model: 'flare',
    }
    assertPublishedImageFits(image)
    const response = buildPublishedImageResponse({
      ...image,
      processingTime: 100,
    })
    expect(Buffer.byteLength(JSON.stringify(response))).toBeLessThanOrEqual(2048)
    expect(JSON.parse(response.content[0]?.text ?? '{}')).toEqual({
      resource: { uri: 'file:///tmp/a.png', name: 'a.png', mimeType: 'image/png' },
      metadata: { provider: 'openai', model: 'flare', processingTime: 100 },
    })
  })

  it('rebuilds oversized success and public errors as safe short responses', () => {
    const response = buildPublicImageError({
      code: 'UPSTREAM_RESPONSE',
      message: 'bad '.repeat(1000),
      suggestion: 'retry '.repeat(1000),
      details: { provider: 'openai', stage: 'receive', statusCode: 502, prompt: 'secret' },
    } satisfies PublicError)
    expect(response.isError).toBe(true)
    expect(Buffer.byteLength(JSON.stringify(response))).toBeLessThanOrEqual(2048)
    expect(JSON.stringify(response)).not.toContain('secret')
  })

  it('rejects timestamps, causes, and arbitrary details', () => {
    const response = buildPublicImageError({
      code: 'INPUT_LIMIT',
      message: 'limit',
      suggestion: 'reduce',
      details: {
        provider: 'openai',
        cause: 'secret',
        inputIndex: 20,
        timestamp: 'private',
      },
    })
    expect(JSON.stringify(response)).not.toMatch(/secret|private|20/)
    expect(Buffer.byteLength(JSON.stringify(response))).toBeLessThanOrEqual(2048)
  })
})
