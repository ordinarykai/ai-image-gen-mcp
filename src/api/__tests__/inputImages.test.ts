import { describe, expect, it } from 'vitest'
import type { ReferenceDescriptor } from '../../types/image.js'
import {
  assertInlineBudget,
  base64Length,
  measureInlineRequestFromDescriptors,
} from '../inputImages.js'

describe('descriptor-based inline estimation', () => {
  const descriptor = (byteLength: number): ReferenceDescriptor => ({
    inputIndex: 1,
    absolutePath: '/tmp/image.png',
    mimeType: 'image/png',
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

  it('rejects a request over the body budget', () => {
    expect(assertInlineBudget(100, 100).success).toBe(true)
    expect(assertInlineBudget(100, 101).success).toBe(false)
  })
})
