import fs, { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { classifyImageStatus } from '../../api/errorClassification.js'
import type { ImageProvider, ModelCapabilities, ResolvedImageJob } from '../../api/imageClient.js'
import { normalizeJobImage } from '../../api/imageTransport.js'
import {
  grayscalePngFixture,
  imageFixture,
  malformedJpegFixture,
  truncatedImageFixture,
} from '../../tests/helpers/imageFixtures.js'
import { expectDefined, parseToolPayload, readPath } from '../../tests/helpers/inspect.js'
import {
  IMAGE_REQUEST_TIMEOUT_MS,
  type ImageMimeType,
  type NormalizedImage,
} from '../../types/image.js'
import { Ok } from '../../types/result.js'
import { PublicImageError } from '../../utils/errors.js'
import * as mimeUtils from '../../utils/mimeUtils.js'
import { SecurityManager } from '../../utils/security.js'
import { createImageProviderRegistry } from '../imageProviderRegistry.js'
import { MCPServerImpl } from '../mcpServer.js'

const PNG = imageFixture('png')
const PNG_ALPHA = imageFixture('png-alpha')

function largeTransparentPng(): Buffer {
  const edge = 4096
  return grayscalePngFixture({
    width: edge,
    height: edge,
    compressed: deflateSync(Buffer.alloc((edge + 1) * edge)),
    transparency: [Buffer.from([0, 0])],
  })
}

const capabilities: ModelCapabilities = {
  generate: {
    imageSizes: ['1K'],
    aspectRatios: ['1:1'],
    outputFormats: ['png', 'jpeg'],
    responseMimeTypes: ['image/png', 'image/jpeg'],
    transparentBackground: true,
    googleSearch: false,
  },
  edit: {
    imageSizes: ['1K'],
    aspectRatios: ['1:1'],
    outputFormats: ['png', 'jpeg'],
    responseMimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
    transparentBackground: true,
    googleSearch: false,
    maxReferences: 16,
    referenceMimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
  },
  nativeOptions: {},
}

type Executor = (job: ResolvedImageJob) => Promise<NormalizedImage>

describe('request and output boundaries', () => {
  let outputDir: string
  let execute: ReturnType<typeof vi.fn<Executor>>
  let classify: (error: unknown) => Error
  let limits: ModelCapabilities['limits']
  let responseMimeTypes: readonly ImageMimeType[]
  let impl: MCPServerImpl

  function buildServer(): void {
    const provider: ImageProvider = {
      id: 'test',
      defaultBaseUrl: 'https://images.example/v1',
      models: new Map([
        [
          'test-model',
          {
            ...capabilities,
            ...(capabilities.generate && {
              generate: { ...capabilities.generate, responseMimeTypes },
            }),
            ...(limits && { limits }),
          },
        ],
      ]),
      nativeVariables: {},
      validateConfig: () => Ok(undefined),
      preflight: () => Ok({}),
      loadTransport: async () => execute,
      classifyError: (error) => classify(error),
    }
    const registry = createImageProviderRegistry([provider])
    const binding = registry.bind({
      IMAGE_PROVIDER: 'test',
      IMAGE_MODEL: 'test-model',
      IMAGE_API_KEY: 'test-key',
      IMAGE_OUTPUT_DIR: outputDir,
    })
    impl = new MCPServerImpl({}, binding, registry)
  }

  beforeEach(async () => {
    outputDir = await mkdtemp(resolve(tmpdir(), 'request-boundaries-'))
    await mkdir(resolve(tmpdir()), { recursive: true })
    execute = vi.fn<Executor>(async () => ({ data: PNG, mimeType: 'image/png' }))
    limits = undefined
    responseMimeTypes = ['image/png', 'image/jpeg']
    classify = (error: unknown): Error =>
      error instanceof Error ? error : new Error('Image request failed')
    buildServer()
  })

  afterEach(async () => {
    await rm(outputDir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  async function writeReference(name: string, data: Buffer): Promise<string> {
    const filePath = resolve(outputDir, name)
    await writeFile(filePath, data)
    return filePath
  }

  function bound(result: unknown): number {
    return Buffer.byteLength(JSON.stringify(result), 'utf8')
  }

  function errorCode(result: unknown): unknown {
    return readPath(parseToolPayload(result), 'error', 'code')
  }

  it('rejects invalid arguments before loading a transport or writing a file', async () => {
    const result = await impl.callTool('generate_image', {
      prompt: 'test',
      inputImagePaths: ['relative.png'],
    })
    expect(result.isError).toBe(true)
    expect(errorCode(result)).toBe('INVALID_INPUT')
    expect(execute).not.toHaveBeenCalled()
    expect(await readdir(outputDir)).toEqual([])
  })

  it('orders references and preserves alpha information for the adapter', async () => {
    const first = await writeReference('first.png', PNG)
    const second = await writeReference('second.png', PNG_ALPHA)
    const result = await impl.callTool('generate_image', {
      prompt: 'keep "春日限定"',
      inputImagePaths: [first, second],
    })
    expect(result.isError).toBe(false)
    expect(execute).toHaveBeenCalledOnce()
    const job = execute.mock.calls[0]?.[0]
    expect(job?.operation).toBe('edit')
    expect(job?.references.map((item) => item.data)).toEqual([PNG, PNG_ALPHA])
    expect(job?.references[1]?.hasAlpha).toBe(true)
    expect(job?.prompt).toBe('keep "春日限定"')
  })

  it('passes inline images to the adapter in order without input files', async () => {
    const result = await impl.callTool('generate_image', {
      prompt: 'use both references',
      inputImages: [PNG, PNG_ALPHA].map((image) => ({
        mimeType: 'image/png',
        data: image.toString('base64'),
      })),
    })
    expect(result.isError).toBe(false)
    expect(execute).toHaveBeenCalledOnce()
    const job = execute.mock.calls[0]?.[0]
    expect(job?.operation).toBe('edit')
    expect(job?.references.map((item) => item.data)).toEqual([PNG, PNG_ALPHA])
    expect(job?.references[1]?.hasAlpha).toBe(true)
    expect(await readdir(outputDir)).toHaveLength(1)
  })

  it.each([
    ['invalid Base64', { inputImages: [{ mimeType: 'image/png', data: 'aa=a' }] }],
    [
      'a MIME mismatch',
      { inputImages: [{ mimeType: 'image/jpeg', data: PNG.toString('base64') }] },
    ],
    [
      'both input fields',
      {
        inputImagePaths: [resolve('reference.png')],
        inputImages: [{ mimeType: 'image/png', data: PNG.toString('base64') }],
      },
    ],
  ])('rejects %s before calling the adapter', async (_label, args) => {
    const result = await impl.callTool('generate_image', { prompt: 'edit', ...args })
    expect(errorCode(result)).toBe('INVALID_INPUT')
    expect(execute).not.toHaveBeenCalled()
  })

  it('rejects oversized inline references using the same byte limits as files', async () => {
    limits = { maxReferenceBytes: PNG.length - 1 }
    buildServer()
    const result = await impl.callTool('generate_image', {
      prompt: 'edit',
      inputImages: [{ mimeType: 'image/png', data: PNG.toString('base64') }],
    })
    expect(errorCode(result)).toBe('INPUT_LIMIT')
    expect(execute).not.toHaveBeenCalled()
  })

  it('rejects a missing second reference before an upstream call', async () => {
    const first = await writeReference('first.png', PNG)
    const result = await impl.callTool('generate_image', {
      prompt: 'order',
      inputImagePaths: [first, resolve(outputDir, 'PRIVATE-MISSING-REFERENCE.png')],
    })
    expect(result.isError).toBe(true)
    expect(readPath(parseToolPayload(result), 'error')).toMatchObject({
      code: 'INVALID_INPUT',
      message: 'Reference 2: the file could not be found.',
      suggestion: 'Check the absolute path and provide an existing image file.',
      details: { inputIndex: 2 },
    })
    expect(bound(result)).toBeLessThanOrEqual(2048)
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE-MISSING-REFERENCE|ENOENT/u)
    expect(execute).not.toHaveBeenCalled()
    expect(await readdir(outputDir)).toEqual(['first.png'])
  })

  it('reports a reference that cannot be opened during preflight', async () => {
    const first = await writeReference('first.png', PNG)
    const second = await writeReference('PRIVATE-REFERENCE.png', PNG)
    const realSecond = await fs.realpath(second)
    const open = fs.open
    vi.spyOn(fs, 'open').mockImplementation(async (filePath, flags, mode) => {
      if (filePath === realSecond) {
        throw Object.assign(new Error(`PRIVATE-OS-DETAIL ${realSecond}`), { code: 'EACCES' })
      }
      return open(filePath, flags, mode)
    })
    const result = await impl.callTool('generate_image', {
      prompt: 'order',
      inputImagePaths: [first, second],
    })
    expect(readPath(parseToolPayload(result), 'error')).toMatchObject({
      code: 'INVALID_INPUT',
      message: 'Reference 2: the file could not be opened for reading.',
      suggestion: 'Make sure the MCP server can read the file, or choose another reference image.',
      details: { inputIndex: 2 },
    })
    expect(bound(result)).toBeLessThanOrEqual(2048)
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE-REFERENCE|PRIVATE-OS-DETAIL|EACCES/u)
    expect(execute).not.toHaveBeenCalled()
  })

  it.each([
    [
      'private-extension',
      'unsupported format',
      'Use a reference image with one of these extensions',
    ],
    ['jpg', 'does not match its file extension', 'Use a file whose extension matches the image'],
  ])(
    'reports a safe indexed diagnosis for a second .%s reference',
    async (extension, message, suggestion) => {
      const first = await writeReference('first.png', PNG)
      const second = await writeReference(`PRIVATE-REFERENCE.${extension}`, PNG)
      const result = await impl.callTool('generate_image', {
        prompt: 'order',
        inputImagePaths: [first, second],
      })
      expect(readPath(parseToolPayload(result), 'error')).toMatchObject({
        code: 'INVALID_INPUT',
        message: expect.stringContaining(message),
        suggestion: expect.stringContaining(suggestion),
        details: { inputIndex: 2 },
      })
      expect(bound(result)).toBeLessThanOrEqual(2048)
      expect(JSON.stringify(result)).not.toMatch(/PRIVATE-REFERENCE|private-extension/u)
      expect(execute).not.toHaveBeenCalled()
    }
  )

  it('reports a second reference changed after preflight without exposing the I/O cause', async () => {
    const first = await writeReference('first.png', PNG)
    const second = await writeReference('PRIVATE-REFERENCE.png', PNG)
    const realSecond = await fs.realpath(second)
    const open = fs.open
    let opens = 0
    vi.spyOn(fs, 'open').mockImplementation(async (filePath, flags, mode) => {
      if (filePath === realSecond) {
        opens += 1
        if (opens === 2) {
          await rm(second)
        }
      }
      return open(filePath, flags, mode)
    })
    const result = await impl.callTool('generate_image', {
      prompt: 'order',
      inputImagePaths: [first, second],
    })
    expect(readPath(parseToolPayload(result), 'error')).toMatchObject({
      code: 'INVALID_INPUT',
      message: 'Reference 2: the file changed during the request.',
      suggestion: 'Keep reference files unchanged while a request is in progress.',
      details: { inputIndex: 2 },
    })
    expect(bound(result)).toBeLessThanOrEqual(2048)
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE-REFERENCE|ENOENT/u)
    expect(opens).toBe(2)
    expect(execute).not.toHaveBeenCalled()
  })

  it.each([{ maxReferenceBytes: 2 }, { maxTotalReferenceBytes: 5 }])(
    'enforces model input limits before decoding references (%j)',
    async (modelLimits) => {
      limits = modelLimits
      buildServer()
      const first = await writeReference('first.png', Buffer.from('bad'))
      const second = await writeReference('second.png', Buffer.from('bad'))
      const result = await impl.callTool('generate_image', {
        prompt: 'test',
        inputImagePaths: [first, second],
      })
      expect(errorCode(result)).toBe('INPUT_LIMIT')
      expect(execute).not.toHaveBeenCalled()
    }
  )

  it('classifies an upstream missing image as a bounded public error', async () => {
    execute.mockRejectedValueOnce(new Error('UPSTREAM-SECRET-MARKER returned no image'))
    classify = (): Error =>
      new PublicImageError('UPSTREAM_RESPONSE', 'No image was returned.', 'Retry.')
    buildServer()
    const result = await impl.callTool('generate_image', { prompt: 'test' })
    expect(result.isError).toBe(true)
    expect(errorCode(result)).toBe('UPSTREAM_RESPONSE')
    expect(bound(result)).toBeLessThanOrEqual(2048)
    expect(JSON.stringify(result)).not.toContain('UPSTREAM-SECRET-MARKER')
    expect(await readdir(outputDir)).toEqual([])
  })

  it('does not publish truncated or MIME-conflicting adapter output', async () => {
    const truncated = truncatedImageFixture('png')
    execute.mockResolvedValueOnce({ data: truncated, mimeType: 'image/png' })
    const first = await impl.callTool('generate_image', { prompt: 'truncated' })
    expect(errorCode(first)).toBe('UPSTREAM_RESPONSE')
    expect(await readdir(outputDir)).toEqual([])

    execute.mockResolvedValueOnce({ data: PNG, mimeType: 'image/jpeg' })
    const second = await impl.callTool('generate_image', { prompt: 'conflict' })
    expect(errorCode(second)).toBe('UPSTREAM_RESPONSE')
    expect(await readdir(outputDir)).toEqual([])
  })

  it('does not publish adapter output outside the operation MIME types', async () => {
    responseMimeTypes = ['image/jpeg']
    buildServer()
    const result = await impl.callTool('generate_image', { prompt: 'test' })
    expect(errorCode(result)).toBe('UPSTREAM_RESPONSE')
    expect(await readdir(outputDir)).toEqual([])
  })

  it('returns UPSTREAM_RESPONSE without publishing invalid JPEG scan data', async () => {
    const data = malformedJpegFixture('entropy').toString('base64')
    execute.mockImplementation(async (job) => normalizeJobImage(job, data))
    const result = await impl.callTool('generate_image', { prompt: 'test', outputFormat: 'jpeg' })
    expect(errorCode(result)).toBe('UPSTREAM_RESPONSE')
    expect(await readdir(outputDir)).toEqual([])
  })

  it('does not publish an opaque PNG for a transparent request', async () => {
    execute.mockImplementation(async (job) => normalizeJobImage(job, PNG.toString('base64')))
    const result = await impl.callTool('generate_image', {
      prompt: 'test',
      transparentBackground: true,
    })
    expect(errorCode(result)).toBe('UPSTREAM_RESPONSE')
    expect(await readdir(outputDir)).toEqual([])
  })

  it('rejects a PNG whose bytes change after transport validation', async () => {
    execute.mockImplementation(async (job) => {
      const result = normalizeJobImage(job, PNG.toString('base64'))
      result.data[0] = 0
      return result
    })
    const result = await impl.callTool('generate_image', { prompt: 'test' })
    expect(errorCode(result)).toBe('UPSTREAM_RESPONSE')
    expect(await readdir(outputDir)).toEqual([])
  })

  it.each([
    [401, 'UPSTREAM_AUTH'],
    [429, 'UPSTREAM_RATE_LIMIT'],
    [503, 'UPSTREAM_FAILURE'],
  ])('preserves the upstream classification for HTTP %i', async (status, code) => {
    execute.mockRejectedValueOnce(classifyImageStatus(status))
    const result = await impl.callTool('generate_image', { prompt: 'test' })
    expect(errorCode(result)).toBe(code)
    expect(readPath(parseToolPayload(result), 'error', 'details', 'statusCode')).toBe(status)
    expect(bound(result)).toBeLessThanOrEqual(2048)
  })

  it('hides the original unknown exception and prompt', async () => {
    const prompt = 'PRIVATE-USER-PROMPT'
    execute.mockRejectedValueOnce(new Error(`RAW-EXCEPTION ${prompt} ${'界'.repeat(8000)}`))
    const result = await impl.callTool('generate_image', { prompt })
    expect(errorCode(result)).toBe('INTERNAL_ERROR')
    expect(bound(result)).toBeLessThanOrEqual(2048)
    expect(JSON.stringify(result)).not.toMatch(/RAW-EXCEPTION|PRIVATE-USER-PROMPT/u)
  })

  it('returns a bounded error even for very long upstream diagnostics', async () => {
    const long = 'x'.repeat(8000)
    execute.mockRejectedValueOnce(new Error('upstream failed'))
    classify = (): Error => new PublicImageError('UPSTREAM_FAILURE', long, long)
    buildServer()
    const result = await impl.callTool('generate_image', { prompt: 'test' })
    expect(result.isError).toBe(true)
    expect(bound(result)).toBeLessThanOrEqual(2048)
    expect(JSON.stringify(result)).not.toContain(long)
  })

  it('preserves a long URI path in a bounded successful response', async () => {
    const longName = `${'a'.repeat(120)}.png`
    const result = await impl.callTool('generate_image', { prompt: 'test', fileName: longName })
    expect(result.isError).toBe(false)
    expect(bound(result)).toBeLessThanOrEqual(2048)
    expect(await readdir(outputDir)).toHaveLength(1)
  })

  it('replaces an ordinary output file without retaining old trailing bytes', async () => {
    const target = resolve(outputDir, 'image.png')
    await writeFile(target, Buffer.alloc(PNG.length + 100, 0x7a))
    const result = await impl.callTool('generate_image', { prompt: 'test', fileName: 'image.png' })
    expect(result.isError).toBe(false)
    expect(await readFile(target)).toEqual(PNG)
  })

  it('leaves a pre-existing symlink target unchanged', async () => {
    const targetDir = resolve(outputDir, 'target')
    const target = resolve(targetDir, 'keep.png')
    const link = resolve(outputDir, 'image.png')
    await mkdir(targetDir, { recursive: true })
    await writeFile(target, PNG)
    const linkType = process.platform === 'win32' ? 'junction' : 'file'
    if (process.platform === 'win32') {
      await symlink(targetDir, link, linkType)
    } else {
      await symlink(target, link, linkType)
    }
    const result = await impl.callTool('generate_image', { prompt: 'test', fileName: 'image.png' })
    expect(result.isError).toBe(true)
    expect(execute).not.toHaveBeenCalled()
    expect(await readFile(target)).toEqual(PNG)
  })

  it('classifies a real rename failure, cleans the staged file, and keeps the old image', async () => {
    const marker = 'PRIVATE-OUTPUT-PATH'
    const target = resolve(outputDir, 'image.png')
    await writeFile(target, PNG_ALPHA)
    const rename = fs.rename
    const commit = vi
      .spyOn(fs, 'rename')
      .mockImplementationOnce((from) => rename(from, resolve(outputDir, marker, 'image.png')))
    const result = await impl.callTool('generate_image', { prompt: 'test', fileName: 'image.png' })
    expect(result.isError).toBe(true)
    expect(errorCode(result)).toBe('FILE_WRITE_FAILED')
    expect(bound(result)).toBeLessThanOrEqual(2048)
    expect(JSON.stringify(result)).not.toContain(marker)
    expect(commit).toHaveBeenCalledOnce()
    expect(await readFile(target)).toEqual(PNG_ALPHA)
    expect(await readdir(outputDir)).toEqual(['image.png'])
  })

  it('returns a short file error and cleans up when the staged image is incomplete', async () => {
    const target = resolve(outputDir, 'image.png')
    await writeFile(target, PNG_ALPHA)
    const stat = fs.stat
    vi.spyOn(fs, 'stat').mockImplementationOnce(async (path, options) => {
      await fs.truncate(path, 1)
      return stat(path, options)
    })
    const result = await impl.callTool('generate_image', { prompt: 'test', fileName: 'image.png' })
    expect(errorCode(result)).toBe('FILE_WRITE_FAILED')
    expect(readPath(parseToolPayload(result), 'error', 'suggestion')).toBe(
      'Check the output directory, file type, and write permissions.'
    )
    expect(bound(result)).toBeLessThanOrEqual(2048)
    expect(await readFile(target)).toEqual(PNG_ALPHA)
    expect(await readdir(outputDir)).toEqual(['image.png'])
  })

  it('includes queue and staging time and freezes processingTime before rename', async () => {
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const hold = Promise.withResolvers<void>()
    const active = Promise.withResolvers<void>()
    execute.mockImplementation(async (job) => {
      if (job.prompt === 'hold') {
        if (execute.mock.calls.length === 2) {
          active.resolve()
        }
        await hold.promise
        throw new Error('release the two occupied slots')
      }
      return { data: PNG, mimeType: 'image/png' }
    })
    const stat = fs.stat
    vi.spyOn(fs, 'stat').mockImplementationOnce((...args) => {
      now += 11
      return stat(...args)
    })
    const rename = fs.rename
    vi.spyOn(fs, 'rename').mockImplementationOnce(async (from, to) => {
      await rename(from, to)
      now += 7
    })
    const holders = [
      impl.callTool('generate_image', { prompt: 'hold' }),
      impl.callTool('generate_image', { prompt: 'hold' }),
    ]
    await active.promise
    const request = impl.callTool('generate_image', { prompt: 'queued', fileName: 'queued.png' })
    expect(execute).toHaveBeenCalledTimes(2)
    now += 20
    hold.resolve()
    const [result] = await Promise.all([request, ...holders])
    expect(readPath(parseToolPayload(result), 'metadata', 'processingTime')).toBe(31)
    expect(now).toBe(38)
    expect(await readFile(resolve(outputDir, 'queued.png'))).toEqual(PNG)
  })

  it('counts output preflight against the deadline before starting upstream work', async () => {
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const sanitizeFilename = SecurityManager.prototype.sanitizeFilename
    const sanitize = vi.spyOn(SecurityManager.prototype, 'sanitizeFilename')
    sanitize.mockImplementation((name) => {
      if (sanitize.mock.calls.length === 2) {
        now = IMAGE_REQUEST_TIMEOUT_MS
      }
      return sanitizeFilename(name)
    })
    const result = await impl.callTool('generate_image', { prompt: 'test', fileName: 'image.png' })
    expect(errorCode(result)).toBe('TIMEOUT')
    expect(execute).not.toHaveBeenCalled()
    expect(await readdir(outputDir)).toEqual([])
  })

  it('rejects an image that expires after staging before the timer fires', async () => {
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const target = resolve(outputDir, 'image.png')
    await writeFile(target, PNG_ALPHA)
    const stat = fs.stat
    vi.spyOn(fs, 'stat').mockImplementationOnce(async (...args) => {
      const result = await stat(...args)
      now = IMAGE_REQUEST_TIMEOUT_MS
      return result
    })
    const result = await impl.callTool('generate_image', { prompt: 'test', fileName: 'image.png' })
    expect(errorCode(result)).toBe('TIMEOUT')
    expect(execute.mock.calls[0]?.[0].signal.aborted).toBe(true)
    expect(await readFile(target)).toEqual(PNG_ALPHA)
    expect(await readdir(outputDir)).toEqual(['image.png'])
    expect((await impl.callTool('generate_image', { prompt: 'retry' })).isError).toBe(false)
  })

  it('validates a large production PNG only once and enforces transparency before saving', async () => {
    const image = largeTransparentPng()
    const inspect = vi.spyOn(mimeUtils, 'inspectImage')
    execute.mockImplementation(async (job) => normalizeJobImage(job, image.toString('base64')))
    const result = await impl.callTool('generate_image', {
      prompt: 'large transparent image',
      fileName: 'large.png',
      transparentBackground: true,
    })
    expect(result.isError).toBe(false)
    expect(inspect.mock.calls.filter(([, verifyPixels]) => verifyPixels === true)).toHaveLength(1)
    expect(await readFile(resolve(outputDir, 'large.png'))).toEqual(image)
  })

  it('cleans up a large validated PNG if cancelled during staging', async () => {
    const image = largeTransparentPng()
    const controller = new AbortController()
    const stat = fs.stat
    vi.spyOn(fs, 'stat').mockImplementationOnce(async (...args) => {
      const result = await stat(...args)
      controller.abort()
      return result
    })
    execute.mockImplementation(async (job) => normalizeJobImage(job, image.toString('base64')))
    await expect(
      impl.callTool('generate_image', { prompt: 'test' }, controller.signal)
    ).rejects.toThrow()
    expect(await readdir(outputDir)).toEqual([])
  })

  it('propagates cancellation before publication and leaves no new file', async () => {
    const controller = new AbortController()
    execute.mockImplementation(async (job) => {
      controller.abort()
      job.signal.throwIfAborted()
      return { data: PNG, mimeType: 'image/png' }
    })
    await expect(
      impl.callTool('generate_image', { prompt: 'test' }, controller.signal)
    ).rejects.toThrow()
    expect(await readdir(outputDir)).toEqual([])
  })

  it('releases capacity after a failed request so a later request succeeds', async () => {
    execute.mockRejectedValueOnce(new PublicImageError('UPSTREAM_FAILURE', 'failed', 'Retry.'))
    const first = await impl.callTool('generate_image', { prompt: 'first' })
    expect(first.isError).toBe(true)
    const second = await impl.callTool('generate_image', { prompt: 'second' })
    expect(second.isError).toBe(false)
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it('publishes only file metadata with no prompt or image bytes in the result', async () => {
    const marker = 'SECRET-PROMPT-MARKER'
    const result = await impl.callTool('generate_image', { prompt: marker })
    expect(result.isError).toBe(false)
    const payload = parseToolPayload(result)
    expect(Object.keys(payload).sort()).toEqual(['metadata', 'resource'])
    expect(JSON.stringify(result)).not.toContain(marker)
    const uri = expectDefined(readPath(payload, 'resource', 'uri'), 'resource uri')
    expect(typeof uri).toBe('string')
    expect(bound(result)).toBeLessThanOrEqual(2048)
  })

  it('preserves an unrecognized suffix and leaves the existing stem untouched', async () => {
    const previous = resolve(outputDir, 'poster.png')
    await writeFile(previous, PNG_ALPHA)
    const result = await impl.callTool('generate_image', { prompt: 'test', fileName: 'poster.v2' })
    expect(result.isError).toBe(false)
    const payload = parseToolPayload(result)
    const uri = readPath(payload, 'resource', 'uri')
    expect(readPath(payload, 'resource', 'name')).toBe('poster.v2.png')
    expect(typeof uri === 'string' && fileURLToPath(uri)).toBe(resolve(outputDir, 'poster.v2.png'))
    expect(await readFile(resolve(outputDir, 'poster.v2.png'))).toEqual(PNG)
    expect(await readFile(previous)).toEqual(PNG_ALPHA)
  })
})
