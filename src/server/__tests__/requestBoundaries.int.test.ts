import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ImageProvider, ModelCapabilities, ResolvedImageJob } from '../../api/imageClient.js'
import { imageFixture, truncatedImageFixture } from '../../tests/helpers/imageFixtures.js'
import { expectDefined, parseToolPayload, readPath } from '../../tests/helpers/inspect.js'
import { Ok } from '../../types/result.js'
import { PublicImageError } from '../../utils/errors.js'
import { createImageProviderRegistry } from '../imageProviderRegistry.js'
import { MCPServerImpl } from '../mcpServer.js'

const PNG = imageFixture('png')
const PNG_ALPHA = imageFixture('png-alpha')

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

type Executor = (
  job: ResolvedImageJob
) => Promise<{ data: Buffer; mimeType: 'image/png' | 'image/jpeg' }>

describe('request and output boundaries', () => {
  let outputDir: string
  let execute: ReturnType<typeof vi.fn<Executor>>
  let classify: (error: unknown) => Error
  let impl: MCPServerImpl

  function buildServer(): void {
    const provider: ImageProvider = {
      id: 'test',
      defaultBaseUrl: 'https://images.example/v1',
      models: new Map([['test-model', capabilities]]),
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

  it('rejects a missing second reference before an upstream call', async () => {
    const first = await writeReference('first.png', PNG)
    const result = await impl.callTool('generate_image', {
      prompt: 'order',
      inputImagePaths: [first, resolve(outputDir, 'missing.png')],
    })
    expect(result.isError).toBe(true)
    expect(errorCode(result)).toBe('INVALID_INPUT')
    expect(execute).not.toHaveBeenCalled()
    expect(await readdir(outputDir)).toEqual(['first.png'])
  })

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
    expect(first.isError).toBe(true)
    expect(await readdir(outputDir)).toEqual([])

    execute.mockResolvedValueOnce({ data: PNG, mimeType: 'image/jpeg' })
    const second = await impl.callTool('generate_image', { prompt: 'conflict' })
    expect(second.isError).toBe(true)
    expect(await readdir(outputDir)).toEqual([])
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

  it('cleans temporary files when publication fails and keeps existing files', async () => {
    const target = resolve(outputDir, 'image.png')
    await writeFile(target, PNG)
    execute.mockImplementation(async () => {
      throw new PublicImageError('FILE_WRITE_FAILED', 'write denied', 'Check permissions.')
    })
    const result = await impl.callTool('generate_image', { prompt: 'test', fileName: 'image.png' })
    expect(result.isError).toBe(true)
    expect(errorCode(result)).toBe('FILE_WRITE_FAILED')
    expect(await readFile(target)).toEqual(PNG)
    expect((await readdir(outputDir)).filter((name) => name.startsWith('.image-'))).toEqual([])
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
})
