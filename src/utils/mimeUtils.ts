import * as path from 'node:path'
import { crc32 } from 'node:zlib'
import type { ImageMimeType } from '../types/image.js'
import type { ImageOutputFormat } from '../types/mcp.js'
import { Logger } from './logger.js'

const logger = new Logger()

const MIME_TO_EXTENSION: ReadonlyMap<string, string> = new Map([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
  ['image/bmp', '.bmp'],
])

const EXTENSION_TO_MIME: ReadonlyMap<string, string> = new Map([
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.bmp', 'image/bmp'],
])

export const DEFAULT_MIME_TYPE = 'image/png'
const DEFAULT_EXTENSION = '.png'
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff])

export const SUPPORTED_MIME_TYPES: readonly string[] = [...MIME_TO_EXTENSION.keys()]

export const SUPPORTED_EXTENSIONS: readonly string[] = [...EXTENSION_TO_MIME.keys()]

export function getExtensionFromMimeType(mimeType: string): string {
  const extension = MIME_TO_EXTENSION.get(mimeType)
  if (extension) {
    return extension
  }

  logger.warn('mimeUtils', `Unknown MIME type encountered, falling back to ${DEFAULT_EXTENSION}`, {
    mimeType,
  })
  return DEFAULT_EXTENSION
}

export function getMimeTypeFromExtension(ext: string): string {
  const normalized = ext.toLowerCase()
  return EXTENSION_TO_MIME.get(normalized) ?? DEFAULT_MIME_TYPE
}

export function normalizeMimeType(mimeType: string): string {
  if (MIME_TO_EXTENSION.has(mimeType)) {
    return mimeType
  }
  logger.warn('mimeUtils', `Unknown MIME type, normalizing to ${DEFAULT_MIME_TYPE}`, { mimeType })
  return DEFAULT_MIME_TYPE
}

export function resolvePreferredOutputFormat(fileName?: string): ImageOutputFormat | undefined {
  if (!fileName) {
    return undefined
  }

  const extension = path.extname(fileName).toLowerCase()
  if (extension === '.png') {
    return 'png'
  }
  if (extension === '.jpg' || extension === '.jpeg') {
    return 'jpeg'
  }
  return undefined
}

export function getMimeTypeForOutputFormat(format: ImageOutputFormat): 'image/png' | 'image/jpeg' {
  return format === 'jpeg' ? 'image/jpeg' : 'image/png'
}

export function matchesImageDataMimeType(
  imageData: Buffer,
  mimeType: 'image/png' | 'image/jpeg'
): boolean {
  const signature = mimeType === 'image/png' ? PNG_SIGNATURE : JPEG_SIGNATURE
  return (
    imageData.length >= signature.length &&
    imageData.subarray(0, signature.length).equals(signature)
  )
}

/**
 * Ensure a filename has an appropriate file extension based on MIME type.
 * - A recognized extension is preserved only when it matches the actual MIME type.
 * - A recognized mismatched extension is replaced with the actual canonical extension.
 * - Missing or unrecognized extensions are completed without discarding the caller's basename.
 */
export function reconcileFileNameExtension(fileName: string, mimeType: string): string {
  const originalExtension = path.extname(fileName)
  const normalizedExtension = originalExtension.toLowerCase()
  const extensionMimeType = EXTENSION_TO_MIME.get(normalizedExtension)
  if (extensionMimeType === mimeType) {
    return fileName
  }

  const newExt = getExtensionFromMimeType(mimeType)
  if (extensionMimeType) {
    return `${fileName.slice(0, -originalExtension.length)}${newExt}`
  }
  return `${fileName}${newExt}`
}

interface ImageChunk {
  name: string
  data: Buffer
  next: number
}

function readPngChunk(bytes: Buffer, offset: number): ImageChunk | undefined {
  if (offset + 12 > bytes.length) {
    return undefined
  }
  const start = offset + 8
  const end = start + bytes.readUInt32BE(offset)
  const name = bytes.toString('latin1', offset + 4, start)
  if (
    end + 4 > bytes.length ||
    !/^[a-zA-Z]{4}$/u.test(name) ||
    crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)
  ) {
    return undefined
  }
  return { name, data: bytes.subarray(start, end), next: end + 4 }
}

function isCompletePng(bytes: Buffer): boolean {
  const header = readPngChunk(bytes, PNG_SIGNATURE.length)
  if (header?.name !== 'IHDR' || !isPngHeader(header.data)) {
    return false
  }
  let imageBytes = 0
  let previous = 'IHDR'
  for (let offset = header.next; offset < bytes.length; ) {
    const chunk = readPngChunk(bytes, offset)
    if (!chunk || chunk.name === 'IHDR') {
      return false
    }
    if (chunk.name === 'IEND') {
      return chunk.data.length === 0 && imageBytes > 0 && chunk.next === bytes.length
    }
    if (chunk.name === 'IDAT') {
      if (imageBytes && previous !== 'IDAT') {
        return false
      }
      imageBytes += chunk.data.length
    }
    previous = chunk.name
    offset = chunk.next
  }
  return false
}

function isPngHeader(header: Buffer): boolean {
  if (header.length !== 13 || header.readUInt32BE(0) === 0 || header.readUInt32BE(4) === 0) {
    return false
  }
  const depths = new Map([
    [0, [1, 2, 4, 8, 16]],
    [2, [8, 16]],
    [3, [1, 2, 4, 8]],
    [4, [8, 16]],
    [6, [8, 16]],
  ])
  return (
    (depths.get(header.readUInt8(9))?.includes(header.readUInt8(8)) ?? false) &&
    header[10] === 0 &&
    header[11] === 0 &&
    (header[12] === 0 || header[12] === 1)
  )
}

function findJpegScanEnd(bytes: Buffer, start: number): number {
  let offset = start
  let hasData = false
  while (offset < bytes.length) {
    const marker = bytes.indexOf(0xff, offset)
    if (marker < 0) {
      break
    }
    offset = marker + 1
    hasData ||= marker > start
    while (bytes[offset] === 0xff) {
      offset += 1
    }
    const code = bytes[offset]
    if (code === 0) {
      hasData = true
    } else if (code === undefined || code < 0xd0 || code > 0xd7) {
      return hasData ? marker : -1
    }
    offset += 1
  }
  return -1
}

const JPEG_FRAME_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
])

function isJpegFrame(bytes: Buffer, offset: number, length: number): boolean {
  return (
    length >= 11 &&
    bytes.readUInt16BE(offset + 3) > 0 &&
    bytes.readUInt16BE(offset + 5) > 0 &&
    length === 8 + 3 * bytes.readUInt8(offset + 7)
  )
}

function jpegSegmentLength(bytes: Buffer, offset: number, marker: number): number {
  if (marker < 0xc0 || (marker >= 0xd0 && marker <= 0xd8) || offset + 2 > bytes.length) {
    return 0
  }
  const length = bytes.readUInt16BE(offset)
  return length >= 2 && offset + length <= bytes.length ? length : 0
}

function isJpegScan(bytes: Buffer, offset: number, length: number, hasFrame: boolean): boolean {
  return hasFrame && length >= 8 && length === 6 + 2 * bytes.readUInt8(offset + 2)
}

function skipJpegMarkerPrefix(bytes: Buffer, offset: number): number {
  while (bytes[offset] === 0xff) {
    offset += 1
  }
  return offset
}

function isCompleteJpeg(bytes: Buffer): boolean {
  let offset = 2
  let hasFrame = false
  let hasScan = false
  while (bytes[offset] === 0xff) {
    offset = skipJpegMarkerPrefix(bytes, offset)
    const marker = bytes[offset] ?? 0
    offset += 1
    if (marker === 0xd9) {
      return hasScan && offset === bytes.length
    }
    const length = jpegSegmentLength(bytes, offset, marker)
    const end = offset + length
    if (!length) {
      return false
    }
    if (JPEG_FRAME_MARKERS.has(marker)) {
      hasFrame = isJpegFrame(bytes, offset, length)
    }
    if (marker === 0xda) {
      if (!isJpegScan(bytes, offset, length, hasFrame)) {
        return false
      }
      offset = findJpegScanEnd(bytes, end)
      hasScan = true
    } else {
      offset = end
    }
  }
  return false
}

function readWebpChunk(bytes: Buffer, offset: number): ImageChunk | undefined {
  if (offset + 8 > bytes.length) {
    return undefined
  }
  const length = bytes.readUInt32LE(offset + 4)
  const end = offset + 8 + length
  const next = end + (length % 2)
  if (next > bytes.length || (next > end && bytes[end] !== 0)) {
    return undefined
  }
  return {
    name: bytes.toString('latin1', offset, offset + 4),
    data: bytes.subarray(offset + 8, end),
    next,
  }
}

function isWebpBitstream(chunk: ImageChunk): boolean {
  const { data } = chunk
  if (chunk.name === 'VP8L') {
    return data.length > 5 && data[0] === 0x2f && (data.readUInt8(4) & 0xe0) === 0
  }
  return (
    data.length > 10 &&
    (data.readUInt8(0) & 1) === 0 &&
    data[3] === 0x9d &&
    data[4] === 0x01 &&
    data[5] === 0x2a &&
    (data.readUInt16LE(6) & 0x3fff) > 0 &&
    (data.readUInt16LE(8) & 0x3fff) > 0 &&
    data.readUIntLE(0, 3) >>> 5 <= data.length - 10
  )
}

function isWebpFrame(data: Buffer): boolean {
  const first = readWebpChunk(data, 16)
  if (!first) {
    return false
  }
  const image =
    first.name === 'ALPH' && first.data.length > 1 ? readWebpChunk(data, first.next) : first
  return (
    !!image &&
    (image.name === 'VP8 ' || image.name === 'VP8L') &&
    isWebpBitstream(image) &&
    image.next === data.length
  )
}

interface WebpState {
  animated: boolean
  animationHeader: boolean
  image: boolean
}

function acceptWebpChunk(chunk: ImageChunk, state: WebpState, extended: boolean): boolean {
  switch (chunk.name) {
    case 'VP8X':
      return false
    case 'VP8 ':
    case 'VP8L':
      if (state.image || state.animated || !isWebpBitstream(chunk)) {
        return false
      }
      state.image = true
      return true
    case 'ANIM':
      if (!state.animated || state.animationHeader || chunk.data.length !== 6) {
        return false
      }
      state.animationHeader = true
      return true
    case 'ANMF':
      if (!state.animationHeader || !isWebpFrame(chunk.data)) {
        return false
      }
      state.image = true
      return true
    default:
      return extended
  }
}

function isCompleteWebp(bytes: Buffer): boolean {
  if (bytes.length < 20 || bytes.readUInt32LE(4) !== bytes.length - 8) {
    return false
  }
  const header = readWebpChunk(bytes, 12)
  const extended = header?.name === 'VP8X'
  if (extended && header.data.length !== 10) {
    return false
  }
  const state: WebpState = {
    animated: extended && (header.data.readUInt8(0) & 2) !== 0,
    animationHeader: false,
    image: false,
  }
  for (let offset = extended ? header.next : 12; offset < bytes.length; ) {
    const chunk = readWebpChunk(bytes, offset)
    if (!chunk || !acceptWebpChunk(chunk, state, extended)) {
      return false
    }
    offset = chunk.next
  }
  return state.image
}

/**
 * Detect an alpha channel from a PNG's IHDR colour type (4 = gray+alpha,
 * 6 = RGBA) or a tRNS chunk. Non-PNG bytes report false.
 */
export function pngHasAlphaChannel(bytes: Buffer): boolean {
  if (!matchesImageDataMimeType(bytes, 'image/png')) {
    return false
  }
  const header = readPngChunk(bytes, PNG_SIGNATURE.length)
  if (header?.name !== 'IHDR' || header.data.length !== 13) {
    return false
  }
  const colorType = header.data.readUInt8(9)
  if (colorType === 4 || colorType === 6) {
    return true
  }
  // Colour types 2 and 3 may carry transparency in a tRNS chunk.
  if (colorType === 2 || colorType === 3) {
    for (let offset = header.next; offset + 12 <= bytes.length; ) {
      const chunk = readPngChunk(bytes, offset)
      if (!chunk) {
        return false
      }
      if (chunk.name === 'tRNS') {
        return true
      }
      offset = chunk.next
    }
  }
  return false
}

/** Validate container structure without decoding pixels. */
export function detectCompleteImageMimeType(bytes: Buffer): ImageMimeType | undefined {
  if (matchesImageDataMimeType(bytes, 'image/png') && isCompletePng(bytes)) {
    return 'image/png'
  }
  if (matchesImageDataMimeType(bytes, 'image/jpeg') && isCompleteJpeg(bytes)) {
    return 'image/jpeg'
  }
  if (
    bytes.toString('latin1', 0, 4) === 'RIFF' &&
    bytes.toString('latin1', 8, 12) === 'WEBP' &&
    isCompleteWebp(bytes)
  ) {
    return 'image/webp'
  }
  return undefined
}
