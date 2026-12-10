import { MAX_INPUT_IMAGES, type ReferenceDescriptor, type ReferenceImage } from '../types/image.js'
import type { ImageProvider } from '../types/mcp.js'
import type { Result } from '../types/result.js'
import { Err, Ok } from '../types/result.js'
import { ImageAPIError, PublicImageError } from '../utils/errors.js'

export function toBase64(data: ReferenceImage['data']): string {
  return typeof data === 'string' ? data : data.toString('base64')
}

/** Measure the JSON envelope without materializing Base64 for binary images. */
export function measureInlineImageRequest(
  images: ReferenceImage[] = [],
  buildRequest: (images: ReferenceImage[]) => unknown
): number {
  let encodedBytes = 0
  const sizeCheckImages = images.map((image) => {
    if (typeof image.data === 'string') {
      return image
    }

    // Standard Base64 is ASCII and requires no JSON escaping.
    encodedBytes += Math.ceil(image.data.length / 3) * 4
    return { mimeType: image.mimeType, data: '' }
  })

  return Buffer.byteLength(JSON.stringify(buildRequest(sizeCheckImages)), 'utf8') + encodedBytes
}

const BASE64_BYTES_PER_TRIPLET = 4
const TRIPLET_SIZE = 3

/** Base64 length for a raw byte count, with no image bytes materialized. */
export function base64Length(byteLength: number): number {
  return Math.ceil(byteLength / TRIPLET_SIZE) * BASE64_BYTES_PER_TRIPLET
}

/**
 * Estimate the full inline request from descriptor sizes before any bytes are
 * read or encoded. `buildRequest` receives one empty Base64 placeholder per
 * reference so the UTF-8 envelope (field names, MIME types, prompt) is counted.
 */
export function measureInlineRequestFromDescriptors(
  descriptors: readonly ReferenceDescriptor[],
  buildRequest: (placeholders: { mimeType: string; data: string }[]) => unknown
): number {
  let encodedBytes = 0
  const placeholders = descriptors.map((descriptor) => {
    encodedBytes += base64Length(descriptor.byteLength)
    return { mimeType: descriptor.allowedMimeTypes[0] ?? 'image/png', data: '' }
  })
  return Buffer.byteLength(JSON.stringify(buildRequest(placeholders)), 'utf8') + encodedBytes
}

/** Reject a descriptor set whose estimated or raw byte total exceeds a platform limit. */
export function assertInlineBudget(
  descriptors: readonly ReferenceDescriptor[],
  maxRequestBodyBytes: number,
  estimate: number
): Result<void, PublicImageError> {
  const rawBytes = descriptors.reduce((total, item) => total + item.byteLength, 0)
  if (estimate > maxRequestBodyBytes || rawBytes > maxRequestBodyBytes) {
    return Err(
      new PublicImageError(
        'INPUT_LIMIT',
        'Reference images exceed the inline request budget.',
        'Use fewer or smaller reference images.'
      )
    )
  }
  return Ok(undefined)
}

/** Provider checks shared by preflight and direct adapter calls. */
export function validateInputImages(
  provider: ImageProvider,
  images: ReferenceImage[] = []
): Result<void, ImageAPIError> {
  if (images.length > MAX_INPUT_IMAGES[provider]) {
    return Err(
      new ImageAPIError(
        `${provider} accepts at most ${MAX_INPUT_IMAGES[provider]} input images`,
        'Reduce the number of reference images'
      )
    )
  }
  const supported =
    provider === 'seedream'
      ? ['image/png', 'image/jpeg']
      : ['image/png', 'image/jpeg', 'image/webp']
  for (const [index, image] of images.entries()) {
    if (!supported.includes(image.mimeType)) {
      return Err(
        new ImageAPIError(
          `Input image ${index + 1}: unsupported ${provider} MIME type`,
          `Use ${supported.join(', ')}`
        )
      )
    }
  }
  return Ok(undefined)
}
