import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ModelCapabilities } from '../../api/imageClient.js'
import { unwrapOrThrow } from '../../types/result.js'
import { createGenerateImageSchema, validateGenerateImageRequest } from '../inputValidator.js'

const capabilities: ModelCapabilities = {
  generate: {
    imageSizes: ['1K', '2K'],
    aspectRatios: ['1:1', '16:9'],
    outputFormats: ['png', 'jpeg'],
    responseMimeTypes: ['image/png', 'image/jpeg'],
    transparentBackground: true,
    googleSearch: false,
  },
  edit: {
    imageSizes: ['1K'],
    allowsPixelSize: true,
    aspectRatios: ['1:1'],
    outputFormats: ['png'],
    responseMimeTypes: ['image/png'],
    transparentBackground: false,
    googleSearch: true,
    maxReferences: 2,
    referenceMimeTypes: ['image/png'],
  },
  nativeOptions: {},
}
const validate = (request: unknown): ReturnType<typeof validateGenerateImageRequest> =>
  validateGenerateImageRequest(request, capabilities, {})

describe('bound image request validation', () => {
  it('declares the union of supported options and limits reference count', () => {
    expect(createGenerateImageSchema(capabilities)).toMatchObject({
      additionalProperties: false,
      properties: {
        inputImagePaths: { minItems: 1, maxItems: 2 },
        imageSize: { anyOf: [{ enum: ['1K', '2K'] }, { pattern: '^[1-9][0-9]*x[1-9][0-9]*$' }] },
        useGoogleSearch: { type: 'boolean' },
      },
    })
  })

  it('preserves the original prompt and ordered absolute paths before file preflight', () => {
    const request = {
      prompt: '  Say "春日限定"  ',
      inputImagePaths: [resolve('first.png'), resolve('second.png')],
      imageSize: '1024x1024',
      useGoogleSearch: true,
    }
    expect(unwrapOrThrow(validate(request))).toEqual({ operation: 'edit', request })
  })

  it.each([
    { inputImagePaths: [] },
    { inputImagePaths: ['relative.png'] },
    { inputImagePaths: [resolve('图'.repeat(1400))] },
    { inputImagePaths: Array(3).fill(resolve('reference.png')) },
    { inputImagePaths: [resolve('reference.png')], imageSize: '2K' },
    { inputImagePaths: [resolve('reference.png')], transparentBackground: true },
    { useGoogleSearch: false },
    { imageSize: '1024x1024' },
    { outputFormat: 'png', fileName: 'photo.JPEG' },
    { transparentBackground: true, fileName: 'photo.jpeg' },
  ])('rejects an invalid shape or unsupported combination', (options) => {
    expect(validate({ prompt: 'test', ...options }).success).toBe(false)
  })

  it('derives JPEG preference from the sanitized file name', () => {
    expect(unwrapOrThrow(validate({ prompt: 'test', fileName: 'photo.JPEG' }))).toMatchObject({
      request: { outputFormat: 'jpeg' },
    })
  })

  it('names the bound native environment setting in the quality migration message', () => {
    const result = validateGenerateImageRequest(
      { prompt: 'test', quality: 'high' },
      { ...capabilities, nativeOptions: { quality: { values: ['auto'] } } },
      { OPENAI_IMAGE_QUALITY: 'quality' }
    )
    expect(result).toMatchObject({
      success: false,
      error: { code: 'INVALID_INPUT', suggestion: expect.stringContaining('OPENAI_IMAGE_QUALITY') },
    })
  })

  it('omits the quality variable from migration guidance when the bound model lacks it', () => {
    const result = validateGenerateImageRequest({ prompt: 'test', quality: 'high' }, capabilities, {
      OPENAI_IMAGE_QUALITY: 'quality',
    })
    expect(result).toMatchObject({
      success: false,
      error: { code: 'INVALID_INPUT', suggestion: expect.stringContaining('Remove quality') },
    })
  })
})
