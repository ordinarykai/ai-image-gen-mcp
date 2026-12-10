import { crc32, deflateSync } from 'node:zlib'

// Pillow-encoded images. Decoding fixed bytes keeps fixtures reproducible
// without an image encoder in the test runtime.
const FIXTURES = {
  png: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQSlsFAAHgATONopnaAAAAAElFTkSuQmCC',
  'png-alpha':
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQSluVAAADcwGTcejtNQAAAABJRU5ErkJggg==',
  jpeg: '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AFf/Z',
  'jpeg-progressive':
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wgARCAARABMDASIAAhEBAxEB/8QAGQABAAMBAQAAAAAAAAAAAAAAAAMEBQIG/8QAFQEBAQAAAAAAAAAAAAAAAAAABAL/2gAMAwEAAhADEAAAAc+Xf87U7igGfmEaWkFN/8QAHRAAAQQCAwAAAAAAAAAAAAAAAwABAgQRMgUSE//aAAgBAQABBQK1V8UJdsJiBLByMA7WoYDtyCjr/8QAHxEAAQMDBQAAAAAAAAAAAAAAAAECAwQREhQ0QVHw/9oACAEDAQE/AY4oHtxc5LoaKm7ItwnuBT//xAAeEQACAQQDAQAAAAAAAAAAAAABAgADETHBExQzgf/aAAgBAgEBPwGmzOOM5FhuN2ibgm0pe31txcT/xAAfEAACAAYDAQAAAAAAAAAAAAABAgADEBEhMRNRgqH/2gAIAQEABj8CExBZG+GAKcbNgjqGRg2NG2xGmpL9U//EAB8QAAIBAgcAAAAAAAAAAAAAAAABETHwECFBgaGx0f/aAAgBAQABPyFLyTiE7EIUkhQaFGeYhqX7BUcR8S9w72xQP//aAAwDAQACAAMAAAAQYDfA/8QAGxEBAAICAwAAAAAAAAAAAAAAAQARMbEhYYH/2gAIAQMBAT8QWvdwqeXiN/Jm3tMmf//EAB0RAQACAQUBAAAAAAAAAAAAAAEAMSERQVGBkfD/2gAIAQIBAT8Q0HvoBk9UwLEVHBtKfrEUz//EACAQAQABAwMFAAAAAAAAAAAAAAERACExQbHBEFFhcaH/2gAIAQEAAT8QPiA7RZUDRA4mLliCsR7TbmgQ2BTVyjQpwkjcbjo0nMoUASwexifGG5Sckb0OHY6D8Nf/2Q==',
  'jpeg-restart':
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAARAAgBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/3QAEAAH/2gAIAQEAAD8ADf/QDf/RDf/Z',
  webp: 'UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAdQs4pUtf+BiOh/AAA=',
}

type ImageFixtureFormat = keyof typeof FIXTURES

/** Return fresh bytes for a valid image. The RGBA fixture has a partially transparent pixel. */
export function imageFixture(format: ImageFixtureFormat): Buffer {
  return Buffer.from(FIXTURES[format], 'base64')
}

/** Keep the format signature but end the image before its container is complete. */
export function truncatedImageFixture(format: ImageFixtureFormat): Buffer {
  const bytes = imageFixture(format)
  return bytes.subarray(0, Math.floor(bytes.length / 2))
}

export function malformedJpegFixture(problem: 'quantization' | 'huffman' | 'entropy'): Buffer {
  const bytes = imageFixture('jpeg')
  if (problem === 'entropy') {
    bytes[bytes.length - 3] = 0xfe
    return bytes
  }
  const marker = problem === 'quantization' ? 0xdb : 0xc4
  const offset = bytes.indexOf(Buffer.from([0xff, marker]))
  const end = offset + 2 + bytes.readUInt16BE(offset + 2)
  return Buffer.concat([bytes.subarray(0, offset), bytes.subarray(end)])
}

function pngChunk(type: string, bytes: Buffer): Buffer {
  const chunk = Buffer.alloc(12 + bytes.length)
  chunk.writeUInt32BE(bytes.length)
  chunk.write(type, 4, 'ascii')
  bytes.copy(chunk, 8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4)
  return chunk
}

/** Build a grayscale PNG with an independently controllable zlib stream and tRNS chunks. */
export function grayscalePngFixture(
  options: {
    readonly width?: number
    readonly height?: number
    readonly interlaced?: boolean
    readonly compressed?: Buffer
    readonly transparency?: readonly Buffer[]
    readonly lateTransparency?: boolean
    readonly padding?: number
    readonly splitIdat?: boolean
  } = {}
): Buffer {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(options.width ?? 1, 0)
  header.writeUInt32BE(options.height ?? 1, 4)
  header[8] = 8
  header[12] = Number(options.interlaced ?? false)
  const compressed = options.compressed ?? deflateSync(Buffer.from([0, 42]))
  const transparency = (options.transparency ?? []).map((bytes) => pngChunk('tRNS', bytes))
  const data = options.splitIdat
    ? [pngChunk('IDAT', compressed.subarray(0, 3)), pngChunk('IDAT', compressed.subarray(3))]
    : [pngChunk('IDAT', compressed)]
  return Buffer.concat([
    imageFixture('png').subarray(0, 8),
    pngChunk('IHDR', header),
    ...(options.lateTransparency ? [] : transparency),
    ...(options.padding ? [pngChunk('paDd', Buffer.alloc(options.padding))] : []),
    ...data,
    ...(options.lateTransparency ? transparency : []),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}
