import * as path from 'node:path'
import { crc32, Inflate, inflateSync } from 'node:zlib'
import type { ImageMimeType } from '../types/image.js'
import type { ImageOutputFormat } from '../types/mcp.js'
import { validateJpeg } from './jpegValidation.js'

const OUTPUT_MIME_TYPES = { png: 'image/png', jpeg: 'image/jpeg' } as const
const IMAGE_EXTENSIONS: Record<ImageMimeType, readonly [string, ...string[]]> = {
  [OUTPUT_MIME_TYPES.jpeg]: ['.jpg', '.jpeg'],
  [OUTPUT_MIME_TYPES.png]: ['.png'],
  'image/webp': ['.webp'],
}
export const IMAGE_MIME_TYPES: readonly ImageMimeType[] = [
  ...Object.values(OUTPUT_MIME_TYPES),
  'image/webp',
]
export const SUPPORTED_EXTENSIONS: readonly string[] = Object.values(IMAGE_EXTENSIONS).flat()
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff])

export function getExtensionFromMimeType(mimeType: ImageMimeType): string {
  return IMAGE_EXTENSIONS[mimeType][0]
}

export function getMimeTypeFromExtension(ext: string): ImageMimeType | undefined {
  const normalized = ext.toLowerCase()
  return IMAGE_MIME_TYPES.find((mimeType) => IMAGE_EXTENSIONS[mimeType].includes(normalized))
}

export function isImageOutputFormat(value: unknown): value is ImageOutputFormat {
  return typeof value === 'string' && Object.hasOwn(OUTPUT_MIME_TYPES, value)
}

export function resolvePreferredOutputFormat(fileName?: string): ImageOutputFormat | undefined {
  if (!fileName) {
    return undefined
  }

  const mimeType = getMimeTypeFromExtension(path.extname(fileName))
  return Object.keys(OUTPUT_MIME_TYPES)
    .filter(isImageOutputFormat)
    .find((format) => OUTPUT_MIME_TYPES[format] === mimeType)
}

export function getMimeTypeForOutputFormat(format: ImageOutputFormat): 'image/png' | 'image/jpeg' {
  return OUTPUT_MIME_TYPES[format]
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
export function reconcileFileNameExtension(fileName: string, mimeType: ImageMimeType): string {
  const originalExtension = path.extname(fileName)
  const extensionMimeType = getMimeTypeFromExtension(originalExtension)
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

const PNG_MAX_DIMENSION = 0x7fffffff
// Enough for a 4096 × 4096 RGBA16 image, including its filter bytes.
const MAX_PNG_SCANLINE_BYTES = 128 * 1024 * 1024 + 8 * 1024
const PNG_COLOR_TYPES: ReadonlyMap<number, { channels: number; depths: readonly number[] }> =
  new Map([
    [0, { channels: 1, depths: [1, 2, 4, 8, 16] }],
    [2, { channels: 3, depths: [8, 16] }],
    [3, { channels: 1, depths: [1, 2, 4, 8] }],
    [4, { channels: 2, depths: [8, 16] }],
    [6, { channels: 4, depths: [8, 16] }],
  ])

interface PngHeader {
  width: number
  height: number
  depth: number
  colorType: number
  bitsPerPixel: number
  interlaced: boolean
}

function parsePngHeader(bytes: Buffer): PngHeader | undefined {
  if (bytes.length !== 13 || bytes[10] !== 0 || bytes[11] !== 0) {
    return undefined
  }
  const width = bytes.readUInt32BE(0)
  const height = bytes.readUInt32BE(4)
  const depth = bytes.readUInt8(8)
  const colorType = bytes.readUInt8(9)
  const interlace = bytes.readUInt8(12)
  const color = PNG_COLOR_TYPES.get(colorType)
  if (
    !width ||
    !height ||
    width > PNG_MAX_DIMENSION ||
    height > PNG_MAX_DIMENSION ||
    !color?.depths.includes(depth) ||
    interlace > 1
  ) {
    return undefined
  }
  return {
    width,
    height,
    depth,
    colorType,
    bitsPerPixel: depth * color.channels,
    interlaced: interlace === 1,
  }
}

interface PngData {
  firstOffset: number
  firstChunk: Buffer
  byteLength: number
}

interface PngChunks {
  imageData?: PngData
  paletteEntries: number
  hasTransparencyChunk: boolean
  previous: string
}

function validPngTransparency(data: Buffer, header: PngHeader, paletteEntries: number): boolean {
  if (header.colorType === 3) {
    return data.length > 0 && data.length <= paletteEntries
  }
  const samples = header.colorType === 0 ? 1 : 3
  if ((header.colorType !== 0 && header.colorType !== 2) || data.length !== samples * 2) {
    return false
  }
  for (let offset = 0; offset < data.length; offset += 2) {
    if (data.readUInt16BE(offset) >= 2 ** header.depth) {
      return false
    }
  }
  return true
}

function acceptPngChunk(
  chunk: ImageChunk,
  offset: number,
  header: PngHeader,
  state: PngChunks
): boolean {
  switch (chunk.name) {
    case 'IDAT':
      if (state.imageData) {
        if (state.previous !== 'IDAT') {
          return false
        }
        state.imageData.byteLength += chunk.data.length
      } else {
        state.imageData = {
          firstOffset: offset,
          firstChunk: chunk.data,
          byteLength: chunk.data.length,
        }
      }
      return true
    case 'PLTE': {
      const entries = chunk.data.length / 3
      if (
        state.imageData ||
        state.paletteEntries ||
        state.hasTransparencyChunk ||
        header.colorType === 0 ||
        header.colorType === 4 ||
        !Number.isInteger(entries) ||
        entries < 1 ||
        entries > (header.colorType === 3 ? 2 ** header.depth : 256)
      ) {
        return false
      }
      state.paletteEntries = entries
      return true
    }
    case 'tRNS':
      if (
        state.imageData ||
        state.hasTransparencyChunk ||
        !validPngTransparency(chunk.data, header, state.paletteEntries)
      ) {
        return false
      }
      state.hasTransparencyChunk = true
      return true
    default:
      // Unknown critical chunks cannot be decoded safely. Ancillary chunks can be skipped.
      return /^[a-z]/u.test(chunk.name)
  }
}

function readPngData(bytes: Buffer, data: PngData): Buffer {
  if (data.firstChunk.length === data.byteLength) {
    return data.firstChunk
  }
  const compressed = Buffer.allocUnsafe(data.byteLength)
  let written = 0
  for (let offset = data.firstOffset; written < compressed.length; ) {
    // The preceding container scan checked the length and CRC of each chunk.
    const start = offset + 8
    const end = start + bytes.readUInt32BE(offset)
    written += bytes.copy(compressed, written, start, end)
    offset = end + 4
  }
  return compressed
}

const ADAM7_PASSES = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const

interface PngScanlines {
  rowBytes: number
  rows: number
}

function pngScanlines(header: PngHeader): PngScanlines[] {
  const passes = header.interlaced ? ADAM7_PASSES : [[0, 0, 1, 1] as const]
  const scanlines: PngScanlines[] = []
  for (const [x, y, dx, dy] of passes) {
    const columns = Math.ceil((header.width - x) / dx)
    const rows = Math.ceil((header.height - y) / dy)
    if (columns > 0 && rows > 0) {
      scanlines.push({ rowBytes: 1 + Math.ceil((columns * header.bitsPerPixel) / 8), rows })
    }
  }
  return scanlines
}

function inflatePngData(compressed: Buffer, expected: number): Buffer | undefined {
  try {
    // Node's typings declare the Buffer-only overload, even with info enabled.
    const result: unknown = inflateSync(compressed, { maxOutputLength: expected, info: true })
    if (
      result &&
      typeof result === 'object' &&
      'buffer' in result &&
      Buffer.isBuffer(result.buffer) &&
      'engine' in result &&
      result.engine instanceof Inflate &&
      result.engine.bytesWritten === compressed.length
    ) {
      return result.buffer
    }
  } catch {
    return undefined
  }
  return undefined
}

function validatePngPixels(bytes: Buffer, header: PngHeader, data: PngData): boolean {
  const scanlines = pngScanlines(header)
  const expected = scanlines.reduce((size, { rowBytes, rows }) => size + rowBytes * rows, 0)
  if (expected > MAX_PNG_SCANLINE_BYTES) {
    return false
  }
  const decoded = inflatePngData(readPngData(bytes, data), expected)
  if (decoded?.length !== expected) {
    return false
  }
  let offset = 0
  for (const { rowBytes, rows } of scanlines) {
    for (let row = 0; row < rows; row += 1) {
      if (decoded.readUInt8(offset) > 4) {
        return false
      }
      offset += rowBytes
    }
  }
  return true
}

function readPngChunks(bytes: Buffer, start: number, header: PngHeader): PngChunks | undefined {
  const state: PngChunks = { paletteEntries: 0, hasTransparencyChunk: false, previous: 'IHDR' }
  for (let offset = start; offset < bytes.length; ) {
    const chunk = readPngChunk(bytes, offset)
    if (!chunk) {
      return undefined
    }
    if (chunk.name === 'IEND') {
      return !chunk.data.length && chunk.next === bytes.length ? state : undefined
    }
    if (!acceptPngChunk(chunk, offset, header, state)) {
      return undefined
    }
    state.previous = chunk.name
    offset = chunk.next
  }
  return undefined
}

function inspectPng(bytes: Buffer, verifyPixels: boolean): { hasAlpha: boolean } | undefined {
  const first = readPngChunk(bytes, PNG_SIGNATURE.length)
  if (first?.name !== 'IHDR') {
    return undefined
  }
  const header = parsePngHeader(first.data)
  if (!header) {
    return undefined
  }
  const state = readPngChunks(bytes, first.next, header)
  if (
    !state?.imageData?.byteLength ||
    (header.colorType === 3 && !state.paletteEntries) ||
    (verifyPixels && !validatePngPixels(bytes, header, state.imageData))
  ) {
    return undefined
  }
  return {
    hasAlpha: header.colorType === 4 || header.colorType === 6 || state.hasTransparencyChunk,
  }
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

type InspectedImage =
  | { mimeType: 'image/png'; hasAlpha: boolean }
  | { mimeType: 'image/jpeg' | 'image/webp'; hasAlpha?: never }

/** Inspect the container and optionally verify bounded PNG scanlines or JPEG scans. */
export function inspectImage(bytes: Buffer, verifyImageData = false): InspectedImage | undefined {
  if (matchesImageDataMimeType(bytes, 'image/png')) {
    const png = inspectPng(bytes, verifyImageData)
    return png && { mimeType: 'image/png', hasAlpha: png.hasAlpha }
  }
  if (matchesImageDataMimeType(bytes, 'image/jpeg')) {
    const valid = verifyImageData ? validateJpeg(bytes) : isCompleteJpeg(bytes)
    return valid ? { mimeType: 'image/jpeg' } : undefined
  }
  if (
    bytes.toString('latin1', 0, 4) === 'RIFF' &&
    bytes.toString('latin1', 8, 12) === 'WEBP' &&
    isCompleteWebp(bytes)
  ) {
    return { mimeType: 'image/webp' }
  }
  return undefined
}
