import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { normalizeImage } from '../../api/imageTransport.js'
import { grayscalePngFixture } from '../../tests/helpers/imageFixtures.js'
import {
  getExtensionFromMimeType,
  getMimeTypeForOutputFormat,
  getMimeTypeFromExtension,
  inspectImage,
  matchesImageDataMimeType,
  reconcileFileNameExtension,
  resolvePreferredOutputFormat,
  SUPPORTED_EXTENSIONS,
} from '../mimeUtils'

describe('mimeUtils', () => {
  describe('PNG data integrity', () => {
    const compressed = deflateSync(Buffer.from([0, 42]))

    it('accepts an interlaced PNG with its zlib stream split across IDAT chunks', () => {
      const bytes = grayscalePngFixture({ compressed, interlaced: true, splitIdat: true })
      expect(normalizeImage(bytes)).toEqual({ data: bytes, mimeType: 'image/png' })
    })

    it.each([
      ['truncated zlib stream', compressed.subarray(0, -1)],
      ['extra compressed bytes', Buffer.concat([compressed, Buffer.from([0])])],
      ['invalid filter', deflateSync(Buffer.from([5, 42]))],
      ['too many decoded bytes', deflateSync(Buffer.alloc(1024 * 1024))],
    ] as const)('rejects CRC-correct chunks containing %s', (_description, data) => {
      expect(() => normalizeImage(grayscalePngFixture({ compressed: data }))).toThrow(
        /PNG image data/u
      )
    })

    it('rejects dimensions that exceed the scanline budget before inflating', () => {
      const bytes = grayscalePngFixture({ width: 50_000, height: 50_000 })
      expect(() => normalizeImage(bytes)).toThrow(/PNG image data/u)
    })
  })

  describe('PNG transparency', () => {
    const transparentSample = Buffer.from([0, 42])

    it('recognizes a valid grayscale transparency sample', () => {
      const bytes = grayscalePngFixture({ transparency: [transparentSample] })
      expect(inspectImage(bytes)?.hasAlpha).toBe(true)
      expect(normalizeImage(bytes, { transparentBackground: true }).data).toEqual(bytes)
    })

    it.each([
      { transparency: [Buffer.from([42])] },
      { transparency: [Buffer.from([1, 0])] },
      { transparency: [transparentSample, transparentSample] },
      { transparency: [transparentSample], lateTransparency: true },
    ])('rejects malformed transparency chunks %#', (options) => {
      const bytes = grayscalePngFixture(options)
      expect(inspectImage(bytes)).toBeUndefined()
      expect(() => normalizeImage(bytes, { transparentBackground: true })).toThrow()
    })
  })

  describe('SUPPORTED_EXTENSIONS', () => {
    // Accepted input extensions are a contract: they gate input-image reading and validation.
    it('contains exactly the supported extensions', () => {
      expect(new Set(SUPPORTED_EXTENSIONS)).toEqual(new Set(['.jpg', '.jpeg', '.png', '.webp']))
    })
  })

  describe('getExtensionFromMimeType', () => {
    it.each([
      ['image/jpeg', '.jpg'],
      ['image/png', '.png'],
      ['image/webp', '.webp'],
    ] as const)('maps %s to %s', (mimeType, extension) => {
      expect(getExtensionFromMimeType(mimeType)).toBe(extension)
    })
  })

  describe('getMimeTypeFromExtension', () => {
    it.each([
      ['.jpg', 'image/jpeg'],
      ['.jpeg', 'image/jpeg'],
      ['.png', 'image/png'],
      ['.webp', 'image/webp'],
    ])('maps %s to %s', (extension, mimeType) => {
      expect(getMimeTypeFromExtension(extension)).toBe(mimeType)
    })

    it('leaves an unknown extension unmapped', () => {
      expect(getMimeTypeFromExtension('.tiff')).toBeUndefined()
    })
  })

  describe('reconcileFileNameExtension', () => {
    it('should append the extension when the name has none', () => {
      expect(reconcileFileNameExtension('photo', 'image/jpeg')).toBe('photo.jpg')
    })

    it('should preserve existing correct extension', () => {
      const result = reconcileFileNameExtension('photo.jpg', 'image/jpeg')

      expect(result).toBe('photo.jpg')
    })

    it('should replace a recognized extension when it does not match the actual MIME type', () => {
      const result = reconcileFileNameExtension('photo.png', 'image/jpeg')

      expect(result).toBe('photo.jpg')
    })

    it('should treat an unrecognized dotted suffix as part of the basename', () => {
      expect(reconcileFileNameExtension('banner.v2', 'image/png')).toBe('banner.v2.png')
    })

    it('should preserve or replace uppercase extensions based on the actual MIME type', () => {
      expect(reconcileFileNameExtension('photo.JPG', 'image/jpeg')).toBe('photo.JPG')
      expect(reconcileFileNameExtension('photo.PNG', 'image/jpeg')).toBe('photo.jpg')
    })
  })

  describe('output format preference', () => {
    it.each([
      [undefined, undefined],
      ['photo', undefined],
      ['banner.v2', undefined],
      ['photo.png', 'png'],
      ['photo.PNG', 'png'],
      ['photo.jpg', 'jpeg'],
      ['photo.JPEG', 'jpeg'],
      ['photo.webp', undefined],
    ] as const)('resolves %s to %s', (fileName, expected) => {
      expect(resolvePreferredOutputFormat(fileName)).toBe(expected)
    })

    it('maps output formats to their exact MIME types', () => {
      expect(getMimeTypeForOutputFormat('png')).toBe('image/png')
      expect(getMimeTypeForOutputFormat('jpeg')).toBe('image/jpeg')
    })

    it('matches PNG and JPEG signatures', () => {
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0])

      expect(matchesImageDataMimeType(png, 'image/png')).toBe(true)
      expect(matchesImageDataMimeType(jpeg, 'image/jpeg')).toBe(true)
      expect(matchesImageDataMimeType(png, 'image/jpeg')).toBe(false)
      expect(matchesImageDataMimeType(Buffer.from('not-an-image'), 'image/png')).toBe(false)
    })
  })
})
