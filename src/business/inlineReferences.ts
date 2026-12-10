import type { LoadedImageReference, ReferenceDescriptor } from '../types/image.js'
import type { InlineImageReference } from '../types/mcp.js'
import { ReferenceInputError } from '../utils/errors.js'
import { inspectImage } from '../utils/mimeUtils.js'

interface InlineReferenceDescriptor
  extends Pick<ReferenceDescriptor, 'mimeType' | 'byteLength' | 'inputIndex'> {
  readonly base64: string
}

export function preflightInlineReference(
  { data, mimeType }: InlineImageReference,
  index: number
): InlineReferenceDescriptor {
  const inputIndex = index + 1
  const padding = data.endsWith('==') ? 2 : Number(data.endsWith('='))
  if (
    data.length === 0 ||
    data.length % 4 !== 0 ||
    /[^A-Za-z0-9+/]/u.test(data.slice(0, data.length - padding))
  ) {
    throw new ReferenceInputError(
      inputIndex,
      'invalid Base64 data.',
      'Use standard padded Base64 image bytes.'
    )
  }
  return { inputIndex, mimeType, byteLength: (data.length / 4) * 3 - padding, base64: data }
}

export function readInlineReference(descriptor: InlineReferenceDescriptor): LoadedImageReference {
  const data = Buffer.from(descriptor.base64, 'base64')
  if (data.toString('base64') !== descriptor.base64) {
    throw new ReferenceInputError(
      descriptor.inputIndex,
      'invalid Base64 data.',
      'Use standard padded Base64 image bytes.'
    )
  }
  const image = inspectImage(data)
  if (image?.mimeType !== descriptor.mimeType) {
    throw new ReferenceInputError(
      descriptor.inputIndex,
      image
        ? 'the image does not match its declared MIME type.'
        : 'the image is invalid or incomplete.',
      'Provide a complete image and its matching MIME type.'
    )
  }
  return { data, ...image }
}
