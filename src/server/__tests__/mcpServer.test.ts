import { readFileSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ImageProvider, ModelCapabilities, ResolvedImageJob } from '../../api/imageClient.js'
import { imageFixture } from '../../tests/helpers/imageFixtures.js'
import {
  expectDefined,
  parseJsonObject,
  parseToolPayload,
  readPath,
} from '../../tests/helpers/inspect.js'
import { Ok } from '../../types/result.js'
import { createImageProviderRegistry } from '../imageProviderRegistry.js'
import { createMCPServer } from '../mcpServer.js'

const png = imageFixture('png')
const capabilities: ModelCapabilities = {
  generate: {
    imageSizes: ['1K'],
    aspectRatios: ['1:1', '16:9'],
    outputFormats: ['png', 'jpeg'],
    responseMimeTypes: ['image/png', 'image/jpeg'],
    transparentBackground: true,
    googleSearch: false,
  },
  nativeOptions: {},
}

describe('instance-bound MCP server', () => {
  let outputDir: string
  const execute = vi.fn(async (_job: ResolvedImageJob) => ({
    data: png,
    mimeType: 'image/png' as const,
  }))
  const preflight = vi.fn<ImageProvider['preflight']>(() => Ok({}))
  const loadTransport = vi.fn<ImageProvider['loadTransport']>(async () => execute)
  const platform: ImageProvider = {
    id: 'test',
    defaultBaseUrl: 'https://images.example/v1',
    models: new Map([['test-model', capabilities]]),
    nativeVariables: {},
    validateConfig: () => Ok(undefined),
    preflight,
    loadTransport,
    classifyError: (error) => (error instanceof Error ? error : new Error('Image request failed')),
  }

  function binding(
    model = 'test-model'
  ): ReturnType<ReturnType<typeof createImageProviderRegistry>['bind']> {
    return createImageProviderRegistry([platform]).bind({
      IMAGE_PROVIDER: 'test',
      IMAGE_MODEL: model,
      IMAGE_MODEL_PROFILE: 'test-model',
      IMAGE_API_KEY: 'test-key',
      IMAGE_OUTPUT_DIR: outputDir,
    })
  }

  beforeEach(async () => {
    vi.clearAllMocks()
    outputDir = await mkdtemp(join(tmpdir(), 'mcp-server-'))
    execute.mockResolvedValue({ data: png, mimeType: 'image/png' })
  })

  afterEach(async () => {
    await rm(outputDir, { recursive: true, force: true })
  })

  it('reports the package name and version', () => {
    const version = parseJsonObject(
      readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')
    )['version']
    expect(createMCPServer({}, binding()).getServerInfo()).toEqual({
      name: 'ai-image-gen-mcp-server',
      version,
    })
  })

  it('lists only options from the bound capabilities without loading a transport', () => {
    const tools = createMCPServer({}, binding()).getToolsList().tools
    const schema = expectDefined(tools[0], 'generate_image').inputSchema
    expect(schema.additionalProperties).toBe(false)
    expect(schema.required).toEqual(['prompt'])
    expect(schema.properties).toMatchObject({
      imageSize: { enum: ['1K'] },
      aspectRatio: { enum: ['1:1', '16:9'] },
      outputFormat: { enum: ['png', 'jpeg'] },
      transparentBackground: { type: 'boolean' },
    })
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual([
      'aspectRatio',
      'fileName',
      'imageSize',
      'outputFormat',
      'prompt',
      'transparentBackground',
    ])
    expect(loadTransport).not.toHaveBeenCalled()
  })

  it.each([
    ['model', 'IMAGE_MODEL'],
    ['provider', 'IMAGE_PROVIDER'],
    ['quality', 'native'],
    ['purpose', 'prompt'],
    ['category', 'prompt'],
    ['blendImages', 'prompt'],
    ['maintainCharacterConsistency', 'prompt'],
    ['useWorldKnowledge', 'prompt'],
    ['unexpected', 'supported'],
  ])('rejects %s before transport loading or provider preflight', async (field, guidance) => {
    const result = await createMCPServer({}, binding()).callTool('generate_image', {
      prompt: 'secret-prompt-marker',
      [field]: null,
    })
    expect(result.isError).toBe(true)
    expect(readPath(parseToolPayload(result), 'error', 'code')).toBe('INVALID_INPUT')
    expect(JSON.stringify(result)).toContain(guidance)
    expect(JSON.stringify(result)).not.toContain('secret-prompt-marker')
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(2048)
    expect(preflight).not.toHaveBeenCalled()
    expect(loadTransport).not.toHaveBeenCalled()
    expect(await readdir(outputDir)).toEqual([])
  })

  it.each([
    { prompt: ' ' },
    { prompt: 'x'.repeat(4001) },
    { prompt: 'test', outputFormat: 'webp' },
    { prompt: 'test', imageSize: '4K' },
    { prompt: 'test', useGoogleSearch: true },
    { prompt: 'test', transparentBackground: true, fileName: 'image.jpg' },
    { prompt: 'test', fileName: 'image.png', outputFormat: 'jpeg' },
    { prompt: 'test', fileName: 'image.webp', outputFormat: 'png' },
  ])('rejects invalid arguments before an upstream request', async (args) => {
    expect((await createMCPServer({}, binding()).callTool('generate_image', args)).isError).toBe(
      true
    )
    expect(loadTransport).not.toHaveBeenCalled()
  })

  it('preserves the prompt, binds the instance once, and publishes only file metadata', async () => {
    const bound = binding('relay-image')
    const server = createMCPServer({}, bound)
    const prompt = '  Keep "春日限定" exactly  '
    const result = await server.callTool('generate_image', { prompt, fileName: '春 日 #.png' })
    expect(result.isError).toBe(false)
    expect(result.content).toHaveLength(1)
    expect(result.content[0]?.type).toBe('text')
    const payload = parseToolPayload(result)
    expect(Object.keys(payload).sort()).toEqual(['metadata', 'resource'])
    expect(payload['metadata']).toEqual({
      provider: 'test',
      model: 'relay-image',
      processingTime: expect.any(Number),
    })
    const uri = readPath(payload, 'resource', 'uri')
    expect(typeof uri).toBe('string')
    expect(await readFile(fileURLToPath(String(uri)))).toEqual(png)
    expect(JSON.stringify(result)).not.toContain(prompt)
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(2048)
    expect(execute).toHaveBeenCalledOnce()
    expect(execute.mock.calls[0]?.[0]).toMatchObject({
      config: bound.config,
      prompt,
      operation: 'generate',
    })
    await server.callTool('generate_image', { prompt: 'next', fileName: 'next.png' })
    expect(loadTransport).toHaveBeenCalledOnce()
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it('rejects unknown tools with a bounded public error', async () => {
    const result = await createMCPServer({}, binding()).callTool('missing', {})
    expect(result.isError).toBe(true)
    expect(loadTransport).not.toHaveBeenCalled()
  })
})
