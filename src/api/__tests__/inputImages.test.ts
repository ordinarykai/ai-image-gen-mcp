import { describe, expect, it } from 'vitest'
import type { ReferenceImage } from '../../types/image.js'
import { measureInlineImageRequest, toBase64, validateInputImages } from '../inputImages.js'

describe('reference image preflight', () => {
  it.each([
    ['gemini', 14],
    ['openai', 16],
    ['seedream', 10],
  ] as const)('accepts the %s count limit of %i images and rejects one more', (provider, limit) => {
    const images = Array.from({ length: limit }, () => ({
      data: 'aW1hZ2U=',
      mimeType: 'image/png',
    }))
    expect(validateInputImages(provider, images).success).toBe(true)
    expect(
      validateInputImages(provider, [...images, { data: 'aW1hZ2U=', mimeType: 'image/png' }])
        .success
    ).toBe(false)
  })

  it.each(['gemini', 'openai', 'seedream'] as const)(
    'identifies an unsupported second reference for %s',
    (provider) => {
      const result = validateInputImages(provider, [
        { data: 'aW1hZ2U=', mimeType: 'image/png' },
        { data: 'aW1hZ2U=', mimeType: 'image/gif' },
      ])
      expect(result.success).toBe(false)
      if (!result.success) {
        expect(result.error.message).toContain('Input image 2')
      }
    }
  )

  it('supports WebP only for Gemini and OpenAI', () => {
    const images = [{ data: 'aW1hZ2U=', mimeType: 'image/webp' }]
    expect(validateInputImages('gemini', images).success).toBe(true)
    expect(validateInputImages('openai', images).success).toBe(true)
    expect(validateInputImages('seedream', images).success).toBe(false)
  })
})

it('counts Base64 padding, JSON escaping, and UTF-8 bytes in inline requests', () => {
  const images: ReferenceImage[] = [
    { data: Buffer.from([1]), mimeType: 'image/png' },
    { data: Buffer.from([2, 3]), mimeType: 'image/png' },
    { data: Buffer.from([4, 5, 6]), mimeType: 'image/jpeg' },
    { data: 'legacy "data"', mimeType: 'image/png' },
  ]
  const buildRequest = (references: ReferenceImage[]): { prompt: string; images: string[] } => ({
    prompt: '画像\n"emoji 🎨"',
    images: references.map(({ data, mimeType }) => `data:${mimeType};base64,${toBase64(data)}`),
  })

  expect(measureInlineImageRequest(images, buildRequest)).toBe(
    Buffer.byteLength(JSON.stringify(buildRequest(images)), 'utf8')
  )
})
