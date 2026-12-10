import type { ReferenceDescriptor, ReferenceImage } from '../types/image.js'
import type { Result } from '../types/result.js'
import { Err, Ok } from '../types/result.js'
import { PublicImageError } from '../utils/errors.js'

export function toBase64(data: ReferenceImage['data']): string {
  return typeof data === 'string' ? data : data.toString('base64')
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
  descriptors: readonly Pick<ReferenceDescriptor, 'byteLength' | 'mimeType'>[],
  buildRequest: (placeholders: { mimeType: string; data: string }[]) => unknown
): number {
  let encodedBytes = 0
  const placeholders = descriptors.map((descriptor) => {
    encodedBytes += base64Length(descriptor.byteLength)
    return { mimeType: descriptor.mimeType, data: '' }
  })
  return Buffer.byteLength(JSON.stringify(buildRequest(placeholders)), 'utf8') + encodedBytes
}

/** Reject a descriptor set whose estimated or raw byte total exceeds a platform limit. */
export function assertInlineBudget(
  maxRequestBodyBytes: number,
  estimate: number
): Result<void, PublicImageError> {
  if (estimate > maxRequestBodyBytes) {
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
