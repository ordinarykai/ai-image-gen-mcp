import { describe, expect, it } from 'vitest'
import { imageFixture, truncatedImageFixture } from './imageFixtures.js'

describe('image fixtures', () => {
  it.each(['png', 'png-alpha', 'jpeg', 'webp'] as const)(
    'returns independent and repeatable %s bytes',
    (format) => {
      const bytes = imageFixture(format)
      const original = Buffer.from(bytes)
      bytes.fill(0)
      expect(imageFixture(format)).toEqual(original)
    }
  )

  it.each(['png', 'png-alpha', 'jpeg', 'webp'] as const)(
    'truncates %s while keeping its header',
    (format) => {
      const full = imageFixture(format)
      const truncated = truncatedImageFixture(format)
      expect(truncated.length).toBeGreaterThanOrEqual(12)
      expect(truncated.length).toBeLessThan(full.length)
      expect(truncated).toEqual(full.subarray(0, truncated.length))
    }
  )

  it('distinguishes RGB from RGBA in the PNG header', () => {
    expect(imageFixture('png')[25]).toBe(2)
    expect(imageFixture('png-alpha')[25]).toBe(6)
  })
})
