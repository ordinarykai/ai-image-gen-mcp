import { describe, expect, it } from 'vitest'
import type { ReferenceDescriptor, ReferenceImage } from '../../types/image.js'
import {
  assertInlineBudget,
  base64Length,
  measureInlineImageRequest,
  measureInlineRequestFromDescriptors,
  toBase64,
  validateInputImages,
} from '../inputImages.js'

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

describe('descriptor-based inline estimation', () => {
  const descriptor = (byteLength: number): ReferenceDescriptor => ({
    inputIndex: 1,
    absolutePath: '/tmp/image.png',
    allowedMimeTypes: ['image/png'],
    identity: `0:1:${byteLength}`,
    byteLength,
  })

  it('computes Base64 length with exact padding', () => {
    expect(base64Length(0)).toBe(0)
    expect(base64Length(1)).toBe(4)
    expect(base64Length(2)).toBe(4)
    expect(base64Length(3)).toBe(4)
    expect(base64Length(4)).toBe(8)
  })

  it('estimates the UTF-8 envelope plus exact Base64 bytes from descriptors', () => {
    const sizes = [1, 4, 5]
    const descriptors = sizes.map(descriptor)
    const build = (
      placeholders: { mimeType: string; data: string }[]
    ): { prompt: string; images: string[] } => ({
      prompt: '画像\n"emoji 🎨"',
      images: placeholders.map((item) => `data:${item.mimeType};base64,${item.data}`),
    })
    const estimate = measureInlineRequestFromDescriptors(descriptors, build)
    const actual = build(
      sizes.map((size) => ({
        mimeType: 'image/png',
        data: Buffer.alloc(size).toString('base64'),
      }))
    )
    expect(estimate).toBe(Buffer.byteLength(JSON.stringify(actual), 'utf8'))
  })

  it('rejects a descriptor set over the request body or raw byte budget', () => {
    expect(assertInlineBudget([descriptor(10)], 100, 60).success).toBe(true)
    expect(assertInlineBudget([descriptor(10)], 100, 101).success).toBe(false)
    expect(assertInlineBudget([descriptor(200)], 100, 40).success).toBe(false)
  })
})
